// 安全版：不读写宿主（WorkBuddy）的任何配置文件。
// 需要 MCP 时，请用 `bus mcp --json` 打印配置，再在 WorkBuddy 里手动添加。
export function ensureMcp() {
  return { ok: false, action: 'manual', reason: '安全版不自动修改 WorkBuddy 配置，请手动添加 MCP' };
}
