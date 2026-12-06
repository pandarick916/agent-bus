// 会话级摘要（APDMem 四层里的第 2 层）：把每个会话压成一张卡，
// 检索时先命中这张卡，再决定要不要展开原始片段。纯本地启发式，不花 token。

function clip(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

// 这些不是「结论」，是状态噪声：限流提示、纯确认语
const NOISE = [
  /使用量已超出频率限制/, /rate limit/i, /^在[。！]?$/, /^好的?[，,]?$/, /^收到[。！]?$/,
];

const isNoise = (t) => NOISE.some((re) => re.test(String(t || '')));

/**
 * @param {Array} events 事件库
 * @returns {Array} 会话卡，按结束时间倒序
 */
export function sessionCards(events) {
  const map = new Map();

  for (const ev of events) {
    if (!ev || !ev.session) continue;
    const key = `${ev.agent}:${ev.session}`;
    let c = map.get(key);
    if (!c) {
      c = {
        key, agent: ev.agent, session: ev.session,
        start: ev.ts || 0, end: ev.ts || 0,
        counts: { user: 0, assistant: 0, tool: 0, failed: 0, note: 0, title: 0 },
        userAsk: '', lastConclusion: '', keyConclusion: '', nextStep: '',
        files: new Map(), notes: [], titles: [],
      };
      map.set(key, c);
    }
    const t = ev.ts || 0;
    if (t && (!c.start || t < c.start)) c.start = t;
    if (t > c.end) c.end = t;

    switch (ev.kind) {
      case 'user':
        c.counts.user++;
        if (!c.userAsk) c.userAsk = clip(ev.text, 160);
        break;
      case 'assistant':
        c.counts.assistant++;
        c.lastConclusion = clip(ev.text, 200);
        // 会话卡要的是「信息量最大的那条结论」，不是最后一句状态话
        if (!isNoise(ev.text) && String(ev.text || '').length > String(c.keyConclusion || '').length) {
          c.keyConclusion = clip(ev.text, 240);
        }
        break;
      case 'tool':
        c.counts.tool++;
        for (const f of ev.files || []) c.files.set(f, (c.files.get(f) || 0) + 1);
        break;
      case 'tool-result':
        if (ev.failed) c.counts.failed++;
        break;
      case 'note':
        c.counts.note++;
        c.notes.push(clip(ev.text, 200));
        c.nextStep = clip(ev.text, 200);
        break;
      case 'title':
        c.counts.title++;
        c.titles.push(clip(ev.text, 60));
        break;
      default:
        break;
    }
  }

  return [...map.values()]
    .map((c) => ({
      key: c.key,
      agent: c.agent,
      session: c.session,
      title: c.titles.at(-1) || '',
      start: c.start,
      end: c.end,
      minutes: c.start && c.end ? Math.max(1, Math.round((c.end - c.start) / 60000)) : 0,
      counts: c.counts,
      userAsk: c.userAsk,
      keyConclusion: c.keyConclusion || c.lastConclusion,
      lastConclusion: c.lastConclusion,
      nextStep: c.nextStep,
      notes: c.notes.slice(-3),
      files: [...c.files.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([f]) => f),
      summaryText: [c.title, c.userAsk, c.keyConclusion || c.lastConclusion, c.nextStep, ...c.notes].filter(Boolean).join(' · '),
    }))
    .sort((a, b) => b.end - a.end);
}

export function formatCard(c) {
  const d = new Date(c.end || 0);
  const when = `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const lines = [`${when} [${c.agent}] ${c.minutes}min · 问 ${c.counts.user} / 结论 ${c.counts.assistant} / 工具 ${c.counts.tool}${c.counts.failed ? ` / 失败 ${c.counts.failed}` : ''}`];
  if (c.title) lines.push(`  标题：${c.title}`);
  if (c.userAsk) lines.push(`  诉求：${c.userAsk}`);
  const concl = c.keyConclusion || c.lastConclusion;
  if (concl) lines.push(`  结论：${concl}`);
  if (c.nextStep) lines.push(`  下一步：${c.nextStep}`);
  if (c.files.length) lines.push(`  改动：${c.files.join('、')}`);
  lines.push(`  key=${c.key}`);
  return lines.join('\n');
}

/** 会话卡的三行摘要（落库用）：诉求 / 结论 / 下一步。 */
export function cardSummary(c) {
  const lines = [];
  if (c.userAsk) lines.push(`诉求：${c.userAsk}`);
  const concl = c.keyConclusion || c.lastConclusion;
  if (concl) lines.push(`结论：${concl}`);
  if (c.nextStep) lines.push(`下一步：${c.nextStep}`);
  else if (c.files.length) lines.push(`改动：${c.files.slice(0, 3).join('、')}`);
  return lines.join('\n');
}

export function cardId(c) {
  return `card:${c.agent}:${c.session}`;
}

/**
 * 把「已结束（静默超过 idleMs）」且还没有卡的会话，落成 kind=card 的事件。
 * @returns {Array} 新增的卡事件
 */
export function pendingCardEvents(events, { idleMs = 10 * 60 * 1000, now = Date.now() } = {}) {
  const existing = new Set(events.filter((e) => e.kind === 'card').map((e) => e.id));
  const out = [];
  for (const c of sessionCards(events)) {
    if (now - c.end < idleMs) continue;       // 还在进行中
    const id = cardId(c);
    if (existing.has(id)) continue;           // 已经落过
    out.push({
      id,
      ts: c.end,
      agent: c.agent,
      session: c.session,
      kind: 'card',
      text: cardSummary(c),
      meta: { minutes: c.minutes, counts: c.counts, files: c.files.slice(0, 6) },
    });
  }
  return out;
}
