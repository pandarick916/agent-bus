// doctor：marketplace 登记的版本要与包内 plugin.json 一致，否则列表里版本对不上
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, '..', 'bin', 'bus.mjs');

function fixture(mktVersion, diskVersion) {
  const wb = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-wb-'));
  const mkt = path.join(wb, 'plugins', 'marketplaces', 'my-experts');
  fs.mkdirSync(path.join(mkt, '.codebuddy-plugin'), { recursive: true });
  fs.writeFileSync(
    path.join(mkt, '.codebuddy-plugin', 'marketplace.json'),
    JSON.stringify({ name: 'my-experts', plugins: [{ name: 'agent-bus-operator', version: mktVersion }] }),
  );
  const pluginDir = path.join(mkt, 'plugins', 'agent-bus-operator', '.codebuddy-plugin');
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify({ name: 'agent-bus-operator', version: diskVersion }));
  return wb;
}

function doctorCheck(wb, project) {
  const out = execFileSync(process.execPath, [cli, 'doctor', '--project', project, '--json'], {
    encoding: 'utf8',
    env: { ...process.env, AGENT_BUS_WORKBUDDY_HOME: wb },
    stdio: 'pipe',
  });
  const j = JSON.parse(out);
  return j.checks.find((c) => c.name === '登记版本与包内一致');
}

function doctorRun(wb, project) {
  const out = execFileSync(process.execPath, [cli, 'doctor', '--project', project, '--json'], {
    encoding: 'utf8', env: { ...process.env, AGENT_BUS_WORKBUDDY_HOME: wb }, stdio: 'pipe',
  });
  return JSON.parse(out);
}

test('doctor flags a marketplace version that differs from the installed package', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-dp-'));
  const same = fixture('2.2.15', '2.2.15');
  const diff = fixture('2.2.15', '2.2.13');
  try {
    const okCheck = doctorCheck(same, project);
    assert.ok(okCheck, '应出现版本一致性检查');
    assert.equal(okCheck.ok, true, okCheck.detail);
    assert.match(okCheck.detail, /2\.2\.15/);

    const badCheck = doctorCheck(diff, project);
    assert.equal(badCheck.ok, false);
    assert.match(badCheck.detail, /2\.2\.15/);
    assert.match(badCheck.detail, /2\.2\.13/);

    // 新手向：出问题时 JSON 里要给出「第一项异常」和总数，且它有名字
    const okRun = doctorRun(same, project);
    const okBad = okRun.checks.filter((c) => !c.ok);
    assert.equal(okRun.bad, okBad.length, 'bad 应等于失败检查项数');
    assert.deepEqual(okRun.firstBad, okBad[0] || null, 'firstBad 应等于第一项失败检查；全通过时为 null');
    const badRun = doctorRun(diff, project);
    assert.ok(badRun.bad >= 1, '版本不一致应至少有一项异常');
    assert.ok(badRun.firstBad && badRun.firstBad.name, '异常时 firstBad 应带检查项名称');
    assert.equal(badRun.firstBad.ok, false);

    // 新手引导：nextStep 只在全部通过时给出；夹具里有些检查会失败，因此按 bad 值断言
    assert.equal(okRun.nextStep ? okRun.bad === 0 : okRun.bad > 0, true, 'nextStep 应与 bad 一致：全绿才有');
    assert.equal(badRun.nextStep, null, '有异常时 nextStep 应为 null');
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
    fs.rmSync(same, { recursive: true, force: true });
    fs.rmSync(diff, { recursive: true, force: true });
  }
});
