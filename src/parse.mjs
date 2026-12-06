// 把两侧的原始会话记录，归一化成同一种「痕迹事件」。
// 事件形状：{ id, ts, agent, session, kind, tool?, files?, text, failed? }

const FILE_KEYS = [
  'file_path', 'filePath', 'path', 'absolute_path', 'target_file',
  'notebook_path', 'filename', 'output_path',
];

export function clip(s, n = 320) {
  if (s == null) return '';
  let t = String(s).replace(/\s+/g, ' ').trim();
  if (t.length > n) t = t.slice(0, n - 1) + '…';
  return t;
}

export function extractFiles(args) {
  let obj = args;
  if (typeof args === 'string') {
    try { obj = JSON.parse(args); } catch { return []; }
  }
  if (!obj || typeof obj !== 'object') return [];
  const files = [];
  for (const key of FILE_KEYS) {
    const v = obj[key];
    if (typeof v === 'string' && v) files.push(v);
  }
  return [...new Set(files)];
}

function toolSummary(name, args) {
  let obj = args;
  if (typeof args === 'string') {
    try { obj = JSON.parse(args); } catch { obj = null; }
  }
  if (!obj || typeof obj !== 'object') return clip(args);
  const prefer = ['command', 'description', 'pattern', 'query', 'url', 'prompt', 'name'];
  for (const key of prefer) {
    if (typeof obj[key] === 'string' && obj[key].trim()) return clip(obj[key]);
  }
  if (obj.file_path) return clip(obj.file_path);
  if (obj.path) return clip(obj.path);
  return clip(JSON.stringify(obj));
}

function looksFailed(text) {
  return /(exit code|exitcode|退出码)[:=\s]*[1-9]/i.test(text || '') ||
    /\b(error|failed|ENOENT|EACCES|Traceback)\b/i.test(text || '');
}

/** WorkBuddy 的 user 消息里混着大量系统注入，只留用户真正说的话。 */
export function cleanWorkbuddyUserText(text) {
  if (!text) return '';
  const q = text.match(/<user_query>([\s\S]*?)<\/user_query>/);
  if (q) return clip(q[1]);
  const stripped = text
    .replace(/<system-reminder[\s\S]*?<\/system-reminder>/g, ' ')
    .replace(/<identity_context[\s\S]*?<\/identity_context>/g, ' ');
  return clip(stripped);
}

export function parseWorkbuddyRecord(o, ctx) {
  if (!o || typeof o !== 'object') return [];
  const base = { agent: 'workbuddy', session: ctx.session, ts: o.timestamp || ctx.fallbackTs || 0 };
  switch (o.type) {
    case 'message': {
      const text = (Array.isArray(o.content) ? o.content : [])
        .filter((c) => c && (c.type === 'input_text' || c.type === 'output_text'))
        .map((c) => c.text || '')
        .join('\n');
      const id = `workbuddy:${o.id || o.timestamp || 'noid'}`;
      if (o.role === 'user') {
        const t = cleanWorkbuddyUserText(text);
        return t ? [{ ...base, kind: 'user', id, text: t }] : [];
      }
      if (o.role === 'assistant') {
        const t = clip(text);
        return t ? [{ ...base, kind: 'assistant', id, text: t }] : [];
      }
      return [];
    }
    case 'function_call':
      return [{
        ...base,
        kind: 'tool',
        id: `workbuddy:${o.id}:${o.callId || ''}`,
        tool: o.name || 'tool',
        files: extractFiles(o.arguments),
        text: toolSummary(o.name, o.arguments),
      }];
    case 'function_call_result': {
      const out = o.output;
      const full = typeof out === 'string' ? out : (out && out.text) || '';
      const head = full.slice(0, 400);
      const failed = o.status
        ? o.status !== 'completed' || /exit code:\s*[1-9]/i.test(head)
        : /^\s*error\b/im.test(head) || /exit code:\s*[1-9]/i.test(head);
      return [{
        ...base,
        kind: 'tool-result',
        id: `workbuddy:result:${o.id || o.timestamp}:${o.callId || ''}`,
        tool: o.name || 'tool',
        text: clip(full, 240),
        failed,
      }];
    }
    case 'ai-title':
      return o.aiTitle ? [{ ...base, kind: 'title', id: `workbuddy:title:${o.id || o.timestamp || 'noid'}`, text: clip(o.aiTitle, 120) }] : [];
    case 'file-history-snapshot': {
      const files = Object.keys(o.snapshot?.trackedFileBackups || {});
      return files.length
        ? [{ ...base, kind: 'files', id: `workbuddy:files:${o.id || o.messageId || o.timestamp || 'noid'}`, files }]
        : [];
    }
    default:
      return [];
  }
}

export function parseDshRecord(o, ctx) {
  if (!o || typeof o !== 'object') return [];
  const base = { agent: 'dsh', session: ctx.session, ts: o.time || 0 };
  // 注意：seq 是「会话内序号」，跨会话会重复，id 必须带 session 才能唯一定位
  const sid = (n) => `dsh:${ctx.session}:${n}`;
  switch (o.type) {
    case 'user/message': {
      if (o.data?.source?.kind === 'user-approval') return []; // 权限策略变更这类系统通知
      let text = (o.data?.content || [])
        .filter((c) => c && c.type === 'text')
        .map((c) => c.text || '')
        .join('\n');
      text = text.replace(/<system-reminder[\s\S]*?<\/system-reminder>/g, ' ').trim();
      if (!text) return [];
      if (/^(Time sampled while preparing|background job )/.test(text)) return [];
      return [{ ...base, kind: 'user', id: sid(o.data?.id || o.seq), text: clip(text) }];
    }
    case 'assistant/message': {
      const text = (o.data?.message?.content || [])
        .filter((c) => c && c.type === 'text')
        .map((c) => c.text || '')
        .join('\n');
      if (!text) return [];
      return [{ ...base, kind: 'assistant', id: sid(o.seq), text: clip(text) }];
    }
    case 'tool/call': {
      const d = o.data || {};
      return [{
        ...base,
        kind: 'tool',
        id: sid(o.seq),
        tool: d.name || 'tool',
        files: extractFiles(d.arguments),
        text: toolSummary(d.name, d.arguments),
      }];
    }
    case 'tool/result': {
      const text = (o.data?.content || []).map((c) => c?.text || '').join('\n');
      return [{
        ...base,
        kind: 'tool-result',
        id: sid(o.seq),
        text: clip(text, 240),
        failed: o.data?.isError === true || /^\s*error\b/im.test(text) || /exit code:\s*[1-9]/i.test(text),
      }];
    }
    case 'session/title':
      return o.data?.title ? [{ ...base, kind: 'title', id: sid(o.seq), text: clip(o.data.title, 120) }] : [];
    case 'goal/change': {
      const g = o.data?.goal || {};
      const t = clip(`${o.data?.operation || 'update'} ${g.objective || ''} (${g.phase || ''})`, 200);
      return t.trim() ? [{ ...base, kind: 'goal', id: sid(o.seq), text: t }] : [];
    }
    default:
      return [];
  }
}
