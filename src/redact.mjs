// 脱敏：密钥、令牌、密码在「入库前」就打码。宁可多打，不要漏打。
// 保留可读的前后几位，方便你自己认出来是哪把钥匙，但不泄露完整值。

const RULES = [
  { name: 'openai/sk-key', re: /\bsk-[A-Za-z0-9_-]{16,}\b/g, mask: (m) => `${m.slice(0, 6)}…${m.slice(-4)}` },
  { name: 'tencent-akid', re: /\bAKID[A-Za-z0-9]{13,}\b/g, mask: (m) => `${m.slice(0, 8)}…${m.slice(-4)}` },
  { name: 'github-token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b/g, mask: (m) => `${m.slice(0, 7)}…${m.slice(-4)}` },
  { name: 'github-pat', re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, mask: (m) => `${m.slice(0, 12)}…${m.slice(-4)}` },
  { name: 'slack-token', re: /\bxox[abpsr]-[A-Za-z0-9-]{10,}\b/g, mask: (m) => `${m.slice(0, 6)}…${m.slice(-4)}` },
  { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, mask: () => 'eyJ…（JWT 已打码）' },
  { name: 'bearer', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi, mask: () => 'Bearer ****' },
  // 形如 api_key: xxx / token=xxx / password="xxx"
  {
    name: 'key-assignment',
    re: /\b(api[_-]?key|access[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd|token)\b\s*[:=]\s*['"]?([A-Za-z0-9._~+/=-]{8,})['"]?/gi,
    mask: (m, key, value) => `${key}=${value.slice(0, 4)}****`,
    groups: true,
  },
  // 连接串里的密码：postgres://user:pass@host
  {
    name: 'url-credential',
    re: /\b([a-z][a-z0-9+.-]*:\/\/[^:@/\s]+:)([^@/\s]{3,})(@)/gi,
    mask: (m, pre, secret, at) => `${pre}****${at}`,
    groups: true,
  },
];

/** 打码文本。返回 {text, hits:[{rule,count}]}。 */
export function redact(input) {
  let text = String(input ?? '');
  const hits = [];
  for (const rule of RULES) {
    let count = 0;
    text = text.replace(rule.re, (...args) => {
      count++;
      if (rule.groups) {
        const groups = args.slice(0, args.length - 2);
        const key = groups[1];
        const value = groups[2];
        return rule.mask(args[0], key, value);
      }
      return rule.mask(args[0]);
    });
    if (count) hits.push({ rule: rule.name, count });
  }
  return { text, hits };
}

/** 快速判断是否含敏感串（审计用，不修改内容）。 */
export function scanSecrets(input) {
  return redact(input).hits;
}
