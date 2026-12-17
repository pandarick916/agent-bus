// 交付门禁：宣布「完成」之前，必须拿出可复核的证据（文件 + 命令退出码），
// 通过才允许登记交接结论。不通过就返回非零退出码并列出缺什么。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { noteEvent } from './store.mjs';
import { parseManifest, verifyManifest, countGlob } from './manifest.mjs';

function runCmd(cmd, cwd, shell = 'cmd') {
  const started = Date.now();
  const opts = { encoding: 'utf8', timeout: 120000, cwd };
  let r;
  if (shell === 'pwsh') {
    r = spawnSync('pwsh', ['-NoProfile', '-Command', cmd], opts);
    // 没装 PowerShell 7 的机器退回 Windows PowerShell 5.1
    if (r.error && r.error.code === 'ENOENT') r = spawnSync('powershell', ['-NoProfile', '-Command', cmd], opts);
  } else if (shell === 'bash') r = spawnSync('bash', ['-c', cmd], opts);
  else r = spawnSync(cmd, { ...opts, shell: true });
  return {
    cmd,
    shell,
    code: r.status === null ? -1 : r.status,
    ms: Date.now() - started,
    tail: `${(r.stdout || '').slice(-400)}${(r.stderr || '').slice(-400)}`.trim(),
    error: r.error ? String(r.error.message || r.error) : '',
  };
}

/**
 * @param {object} o
 * @param {string} o.project
 * @param {string} o.claim   要宣布的完成内容
 * @param {string[]} [o.files] 声称改动的文件（必须真实存在）
 * @param {string[]} [o.cmds]  验证命令（必须全部 exit 0）
 * @param {'cmd'|'pwsh'|'bash'} [o.shell] 命令解释器，默认 cmd
 * @param {string} [o.agent]  谁在交差
 * @param {boolean} [o.writeNote] 通过后是否自动登记
 */
export function runGate({ project, claim, files = [], cmds = [], shell = 'cmd', agent = 'dsh', writeNote = true, manifest = '', expect = null, glob = '' }) {
  const reasons = [];
  const fileChecks = [];

  if (!claim || !String(claim).trim()) reasons.push('缺少 --claim：必须说清你完成了什么');

  for (const f of files) {
    const abs = path.isAbsolute(f) ? f : path.join(project, f);
    const ok = fs.existsSync(abs);
    fileChecks.push({ file: f, ok });
    if (!ok) reasons.push(`声称产出的文件不存在：${f}`);
  }

  const cmdChecks = [];
  for (const c of cmds) {
    const r = runCmd(c, project, shell);
    cmdChecks.push(r);
    if (r.code !== 0) {
      reasons.push(`验证命令失败（exit ${r.code}，${shell}）：${c}${r.error ? ` — ${r.error}` : ''}`);
      if (r.tail) reasons.push(`  输出尾部：${r.tail.slice(-200)}`);
      if (shell === 'cmd' && /(&&|\|\||\$\(|\bexport\b|\bsource\b)/.test(c)) {
        reasons.push('  提示：命令在 cmd.exe 下执行，bash 语法会失败；改用 --shell pwsh / --shell bash 或写成 node 脚本。');
      }
    } else if (/(^|\n)\s*(ℹ|#)\s*tests 0\b/.test(r.tail)) {
      // exit 0 但一个用例都没跑：引号被 shell 改写时会出现，属于假通过
      reasons.push(`验证命令没有执行任何测试（0 个用例）：${c}`);
      reasons.push('  提示：检查引号是否被 shell 改写，或把命令写成 node 脚本再调用。');
    }
  }

  // 编号台账：清单里每一项都要对上（含可选逐项命令），比"文件在不在"更接近人眼验收
  let manifestResult = null;
  if (manifest) {
    const file = path.isAbsolute(manifest) ? manifest : path.join(project, manifest);
    try {
      const items = parseManifest(file);
      manifestResult = verifyManifest(project, items, (cmd) => runCmd(cmd, project, shell));
      if (!manifestResult.ok) {
        reasons.push(`清单未全部对上：${manifestResult.passed}/${manifestResult.total}`);
        for (const f of manifestResult.failed.slice(0, 8)) reasons.push(`  · ${f.id} ${f.path} — ${f.reason}`);
        if (manifestResult.failed.length > 8) reasons.push(`  · 还有 ${manifestResult.failed.length - 8} 项未通过`);
      }
    } catch (err) {
      reasons.push(`清单解析失败：${err.message}`);
    }
  }

  // 数量核对：--expect 27 --glob "shots/*.jpg"
  let expectResult = null;
  if (expect !== null && expect !== undefined && expect !== '') {
    const want = Number(expect);
    const got = countGlob(project, glob || '*');
    expectResult = { want, got, ok: got === want, glob: glob || '*' };
    if (got !== want) reasons.push(`数量不符：期望 ${want} 个，实际 ${got} 个（${glob || '*'}）`);
  }

  if (!fileChecks.length && !cmdChecks.length && !manifestResult && !expectResult) {
    reasons.push('没有任何可复核证据：至少给一个 --file / --cmd / --manifest / --expect');
  }

  const ok = reasons.length === 0;
  if (ok && writeNote) {
    const parts = [String(claim).trim()];
    if (fileChecks.length) parts.push(`产出：${fileChecks.map((f) => f.file).join('、')}`);
    if (cmdChecks.length) parts.push(`验证：${cmdChecks.map((c) => `${c.cmd}(exit 0)`).join('；')}`);
    if (manifestResult) parts.push(`清单：${manifestResult.passed}/${manifestResult.total}`);
    if (expectResult) parts.push(`数量：${expectResult.got}/${expectResult.want}`);
    noteEvent(project, `交差：${parts.join('；')}`, agent, { verified: true });
  }

  return { ok, reasons, files: fileChecks, cmds: cmdChecks, manifest: manifestResult, expect: expectResult, code: ok ? 0 : 3 };
}
