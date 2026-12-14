// 接力条：把「停在哪 / 下一步 / 卡在哪」压成三行，给接手方一眼可读。
// 设计原则：
//  1. 不要求 Agent 主动写（她从会话里自动推），但允许人工用 `bus relay --next "..."` 覆盖；
//  2. 输出必须极短（≤ 3 行、约 100 token），因为它会常驻注入块顶部；
//  3. 字段可扩展：relay 事件里可以带任意附加字段，渲染时按固定三行 + 可选扩展行输出。
import { fmtTs, LABEL, isNoiseText } from './brief.mjs';

export const RELAY_FIELDS = ['stoppedAt', 'next', 'blocked'];

const clip = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

/** 从事件流推算接力条；人工 relay 事件优先。 */
export function computeRelay(events, { now = Date.now(), windowHours = 72 } = {}) {
  const since = now - windowHours * 3600 * 1000;
  const recent = events.filter((e) => (e.ts || 0) >= since);
  const notes = recent.filter((e) => e.kind === 'note' || e.kind === 'relay');

  const meaningful = recent.filter((e) => String(e.text || '').trim().length > 0 && !isNoiseText(e.text)
    && ['note', 'relay', 'user', 'assistant', 'title', 'goal', 'handoff', 'card'].includes(e.kind));
  const last = meaningful.reduce((a, b) => ((b.ts || 0) > (a?.ts || 0) ? b : a), null);
  const pick = (re) => {
    for (const n of [...notes].reverse()) {
      const m = String(n.text || '').match(re);
      if (m && m[1]) return clip(m[1], 60);
    }
    return '';
  };

  const manual = [...notes].reverse().find((e) => e.kind === 'relay' && e.relay);

  const auto = {
    stoppedAt: last
      ? `${fmtTs(last.ts, now)} ${LABEL[last.agent] || last.agent}：${last.kind === 'relay' ? '更新了接力条' : clip(last.text, 48)}`
      : '（本机还没有痕迹）',
    next: pick(/(?:下一步|next)[：:]\s*([^\n]+)/i),
    blocked: pick(/(?:卡在|阻塞|blocked)[：:]\s*([^\n]+)/i),
  };

  const merged = { ...auto };
  for (const [k, v] of Object.entries(manual?.relay || {})) {
    // 人工值只在「真的有内容」时覆盖；像 "22:15 DSH：" 这种空壳一律回退到自动推断
    if (typeof v === 'string' && v.trim() && !/：\s*$/.test(v)) merged[k] = v;
  }
  for (const k of RELAY_FIELDS) if (!merged[k]) merged[k] = k === 'blocked' ? '无' : '—';
  return {
    stoppedAt: merged.stoppedAt,
    next: merged.next,
    blocked: merged.blocked,
    source: manual ? 'manual' : 'auto',
    updatedAt: manual?.ts || last?.ts || 0,
    extra: Object.fromEntries(
      Object.entries(merged).filter(([k, v]) => !RELAY_FIELDS.includes(k) && v),
    ),
  };
}

/** 三行文本（用于 BRIEF / MCP 返回）。 */
export function relayText(relay) {
  return [
    `停在哪：${relay.stoppedAt}`,
    `下一步：${relay.next}`,
    `卡在哪：${relay.blocked}`,
  ].join('\n');
}

/** Markdown 区块（用于注入块顶部）。 */
export function relayBlock(relay, { heading = '接力条', note = '' } = {}) {
  const lines = [
    `### ${heading}${relay.source === 'manual' ? '（人工）' : ''}`,
    `- **停在哪**：${relay.stoppedAt}`,
    `- **下一步**：${relay.next}`,
    `- **卡在哪**：${relay.blocked}`,
  ];
  for (const [k, v] of Object.entries(relay.extra || {})) lines.push(`- **${k}**：${v}`);
  if (note) lines.push(`> ${note}`);
  return lines.join('\n');
}

/** 人工设置接力条（可只改其中几项，其余沿用上一次）。 */
export function setRelay(events, patch, agent = 'dsh') {
  // 只持久化「明确设置」的字段：没设置的保持自动推断，避免把某一次的快照钉死
  const relay = {};
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined && v !== null && String(v).trim() !== '') relay[k] = String(v).trim();
  }
  return {
    relay,
    text: `接力条更新：${Object.keys(relay).map((k) => `${k}=${relay[k]}`).join(' / ')}`,
    agent,
  };
}
