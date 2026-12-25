import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

describe('additional model diagnostics side effects', () => {
  let root: string | undefined;
  afterEach(async () => { if (root) await rm(root, { recursive: true, force: true }); });

  it('reads only model resources without network, subprocesses or filesystem mutations', async () => {
    root = await mkdtemp(join(tmpdir(), 'doctor-model-safety-'));
    const user = join(root, 'user');
    const project = join(root, 'project');
    await Promise.all([mkdir(join(user, 'extensions', 'ensemble-model-judge'), { recursive: true }), mkdir(project)]);
    const marker = join(root, 'side-effect');
    await writeFile(join(user, 'settings.json'), JSON.stringify({ defaultProvider: 'openai', defaultModel: 'gpt-4o', apiKeys: { openai: `!touch ${marker}` }, extensions: [join(root, 'ext.js')], themes: [join(root, 'theme.json')] }));
    await writeFile(join(user, 'models.json'), JSON.stringify({ providers: { openai: { apiKey: `!touch ${marker}` } } }));
    await writeFile(join(user, 'auth.json'), '{invalid');
    await writeFile(join(user, 'extensions', 'ensemble-model-judge', 'config.json'), JSON.stringify({ provider: 'openai', model: 'gpt-4o' }));
    // A fresh Node process instruments builtin ESM bindings after imports and
    // before diagnosis. Only the test harness launches it.
    const script = String.raw`
      import fs from 'node:fs'; import fsp from 'node:fs/promises'; import cp from 'node:child_process';
      import net from 'node:net'; import http from 'node:http'; import https from 'node:https'; import dns from 'node:dns';
      import { syncBuiltinESMExports } from 'node:module'; import { pathToFileURL } from 'node:url';
      const { checkPiConductorModel } = await import(pathToFileURL(process.argv[2]).href);
      const { checkJudgeModel } = await import(pathToFileURL(process.argv[3]).href);
      const { DEFAULT_ENSEMBLE_CONFIG } = await import(pathToFileURL(process.argv[4]).href);
      const { checkPiAuxiliaryModels } = await import(pathToFileURL(process.argv[5]).href);
      const reads = []; const forbidden = [];
      const read = fsp.readFile; fsp.readFile = (...args) => { reads.push(String(args[0])); return read(...args); };
      const block = (obj, names) => { for (const name of names) obj[name] = (...args) => { forbidden.push(name); throw new Error('unexpected ' + name); }; };
      block(fsp, ['writeFile','appendFile','mkdir','rename','unlink','open','chmod','rm','copyFile']);
      block(fs, ['writeFileSync','appendFileSync','mkdirSync','renameSync','unlinkSync','openSync','chmodSync','rmSync','copyFileSync']);
      block(cp, ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork']);
      block(net, ['connect','createConnection']); block(net.Socket.prototype, ['connect']);
      block(http, ['request','get']); block(https, ['request','get']); block(dns, ['lookup','resolve']);
      globalThis.fetch = () => { forbidden.push('fetch'); throw new Error('unexpected fetch'); };
      syncBuiltinESMExports();
      const root = process.argv[1], config = structuredClone(DEFAULT_ENSEMBLE_CONFIG);
      config.conductor.pi = { agentDir: root + '/user', projectDir: root + '/project' };
      config.acp.defaultPreset = 'pi'; config.acp.pi = { runtime: 'builtin' };
      const pi = await checkPiConductorModel({ repoRoot: root, config, backend: 'pi', env: {} });
      const judge = await checkJudgeModel({ repoRoot: root, config, env: {} });
      const auxiliary = await checkPiAuxiliaryModels({ repoRoot: root, config, backend: 'pi', env: {}, conductor: pi });
      console.log(JSON.stringify({ reads, forbidden, pi: pi.status, judge: judge.status, extraction: auxiliary.extraction.status }));
    `;
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', script, root,
      fileURLToPath(new URL('../../dist/doctor/pi-model-check.js', import.meta.url)),
      fileURLToPath(new URL('../../dist/doctor/judge-model-check.js', import.meta.url)),
      fileURLToPath(new URL('../../../core/dist/index.js', import.meta.url)),
      fileURLToPath(new URL('../../dist/doctor/pi-auxiliary-model-check.js', import.meta.url)),
    ], { encoding: 'utf8' });
    const result = JSON.parse(output);
    expect(result.pi).toBe('ok');
    expect(result.judge).toBe('ok');
    expect(result.extraction).toBe('ok');
    expect(result.forbidden).toEqual([]);
    // Each static load checks both models.json files twice: the resource
    // parser reads them, then Pi's schema validator independently reads them.
    // The validator needs the original files to propagate Pi schema errors.
    // The store is attempted once per load; missing files remain harmless.
    // judge の registry 解決（#1390）で user の models.json がさらに2回読まれる。
    expect(result.reads.sort()).toEqual([
      join(user, 'settings.json'), join(user, 'models.json'), join(user, 'models-store.json'), join(project, 'settings.json'), join(project, 'models.json'),
      join(user, 'extensions', 'ensemble-model-judge', 'config.json'), join(user, 'models.json'), join(user, 'models-store.json'),
      join(user, 'settings.json'), join(user, 'models.json'), join(project, 'settings.json'), join(project, 'models.json'),
      join(user, 'models.json'), join(project, 'models.json'),
      join(user, 'models.json'), join(project, 'models.json'),
      join(user, 'models.json'), join(user, 'models.json'),
    ].sort());
  });
});
