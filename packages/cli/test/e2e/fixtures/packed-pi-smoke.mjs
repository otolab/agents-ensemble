// Manual POSIX smoke for locally packed and npm-installed packages; see docs/testing-strategy.md.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

if (process.platform === 'win32' || !process.argv[2]) {
  throw new Error('Usage (POSIX): node packed-pi-smoke.mjs <npm-install-directory>');
}
const install = resolve(process.argv[2]);
const core = join(install, 'node_modules', '@agents-ensemble', 'core');
const cli = join(install, 'node_modules', '.bin', 'ensemble');
const manifest = JSON.parse(await readFile(join(core, 'package.json'), 'utf8'));
const { setProjectTrust } = await import(pathToFileURL(join(core, manifest.main)).href);
assert.equal(manifest.bin, undefined, 'core must not expose a bin');
await access(join(core, 'assets', 'pi', 'pi-cli-env-wrapper.sh'), constants.X_OK);
await assert.rejects(lstat(join(install, 'node_modules', '.bin', 'agents-ensemble-pi-cli-env-wrapper')),
  { code: 'ENOENT' });

const root = await mkdtemp(join(tmpdir(), 'ensemble-packed-pi-'));
const repo = join(root, 'repo');
const agent = join(root, 'agent');
const project = join(repo, '.ensemble', 'pi');
const home = join(root, 'home');
const userRoot = join(root, 'ensemble-user');
const profile = join(root, 'profile.yaml');
const markerPath = join(root, 'marker');
let requests = 0;
const server = createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
    res.writeHead(404).end();
    return;
  }
  requests++;
  req.resume();
  const chunk = {
    id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture-model',
    choices: [{ index: 0, delta: { content: 'Fixture finished.' }, finish_reason: 'stop' }],
  };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write(`data: ${JSON.stringify(chunk)}\n\n`);
  res.end('data: [DONE]\n\n');
});

try {
  await Promise.all([repo, agent, project, home, join(agent, 'extensions')]
    .map((dir) => mkdir(dir, { recursive: true })));
  setProjectTrust(repo, true, { userEnsembleRoot: userRoot });
  execFileSync('git', ['init', '--quiet', '--initial-branch=main', repo]);
  execFileSync('git', ['-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '--allow-empty', '--quiet', '-m', 'fixture']);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = `127.0.0.1:${server.address().port}`;
  const models = { providers: { fixture: {
    api: 'openai-completions', baseUrl: `http://${host}/v1`, apiKey: 'not-real',
    models: [{ id: 'fixture-model', name: 'Fixture model', contextWindow: 8192, maxTokens: 128 }],
  } } };
  for (const dir of [project, agent]) {
    await writeFile(join(dir, 'models.json'), JSON.stringify(models));
    await writeFile(join(dir, 'settings.json'), JSON.stringify({ defaultProvider: 'fixture', defaultModel: 'fixture-model' }));
  }
  // This extension runs inside the real Pi CLI, not the adapter or conductor.
  await writeFile(join(agent, 'extensions', 'marker.ts'), `
import { appendFileSync } from 'node:fs';
export default function(pi) {
  pi.on('session_start', async () => appendFileSync(process.env.FIXTURE_MARKER, JSON.stringify({
    home: process.env.HOME, profile: process.env.USERPROFILE,
    sessions: process.env.PI_CODING_AGENT_SESSION_DIR, pid: process.pid,
    command: process.env.PI_ACP_PI_COMMAND, node: process.env.ENSEMBLE_PI_CLI_NODE,
    executable: process.env.ENSEMBLE_PI_CLI_EXECUTABLE, cliHome: process.env.ENSEMBLE_PI_CLI_HOME,
    cliProfile: process.env.ENSEMBLE_PI_CLI_USERPROFILE,
  }) + '\\n'));
}`);
  await writeFile(join(repo, '.ensemble', 'config.yaml'), [
    'conductor:', `  pi:\n    agentDir: ${JSON.stringify(agent)}\n    projectDir: ${JSON.stringify(project)}`,
    'github:', '  auth:', '    allowGhAuthTokenFallback: false', '  monitor:', '    enabled: false',
    'acp:', '  defaultPreset: pi', '  pi:', '    runtime: builtin',
    '  models:', '    local: fixture/fixture-model', '  tags:', '    default: local',
    'session:', '  worktree: in_repo', '  lazyWorkers: false', '  postLoop:', '    wait: false', '',
  ].join('\n'));
  await writeFile(profile, 'workers:\n  - name: implementer\n    kind: implementer\n');
  const bootstrap = join(root, 'github.mjs');
  // Like the CLI e2e fixture, intercept GitHub GETs. Reject other fetch destinations.
  // This is not a general OS-level network sandbox.
  await writeFile(bootstrap, `
const nativeFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname === 'api.github.com') {
    if ((init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase() !== 'GET') throw Error('fixture blocks writes');
    if (url.pathname === '/repos/fixture/fixture/issues/1') return Response.json({ title: 'Fixture', body: 'Local test', state: 'open', labels: [] });
    if (url.pathname === '/repos/fixture/fixture/issues/1/comments') return Response.json([]);
    if (url.pathname === '/user') return Response.json({ login: 'fixture-operator' });
    throw Error('Unexpected GitHub path ' + url.pathname);
  }
  if (url.host === ${JSON.stringify(host)}) return nativeFetch(input, init);
  throw Error('fixture blocks fetch ' + url);
};`);
  const env = {
    PATH: process.env.PATH, HOME: home, USERPROFILE: home,
    ENSEMBLE_USER_ROOT: userRoot, TMPDIR: root, TMP: root, TEMP: root,
    GITHUB_TOKEN: 'fixture-token', NO_COLOR: '1', FIXTURE_MARKER: markerPath,
    NODE_OPTIONS: `--import=${pathToFileURL(bootstrap).href}`,
  };
  const args = [
    'issue', 'https://github.com/fixture/fixture/issues/1', '--repo-root', repo,
    '--conductor-cwd', repo, '--profile', profile, '--worktree', 'in_repo',
    '--no-github-monitor', '--no-wait',
  ];
  async function run(extra = []) {
    const child = spawn(cli, [...args, ...extra], { cwd: repo, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (data) => { stdout += data; });
    child.stderr.on('data', (data) => { stderr += data; });
    const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, 45_000);
    try {
      const [code, signal] = await once(child, 'close');
      assert.equal(code, 0, `CLI exit ${code}/${signal}\n${stderr}\n${stdout}`);
      return JSON.parse(stdout);
    } finally { clearTimeout(timer); }
  }
  const readMarkers = async () => (await readFile(markerPath, 'utf8')).trim().split('\n').map(JSON.parse);
  function checkMarker(marker) {
    assert.equal(marker.home, home);
    assert.equal(marker.profile, home);
    for (const name of ['command', 'node', 'executable', 'cliHome', 'cliProfile']) assert.equal(marker[name], undefined);
    assert.throws(() => process.kill(marker.pid, 0), { code: 'ESRCH' });
  }
  const first = await run();
  assert.equal(first.workerFailureCount, 0);
  assert.ok(first.workerDispatchCount > 0);
  assert.equal(first.workerResponses[0].name, 'implementer');
  let markers = await readMarkers();
  assert.equal(markers.length, 1);
  checkMarker(markers[0]);
  const workerHome = dirname(markers[0].sessions);
  const mapFile = join(workerHome, '.pi', 'pi-acp', 'session-map.json');
  const map = JSON.parse(await readFile(mapFile, 'utf8'));
  const ids = Object.keys(map.sessions);
  assert.equal(ids.length, 1);
  const transcript = map.sessions[ids[0]].sessionFile;
  assert.equal(dirname(transcript), markers[0].sessions);
  const before = await readFile(transcript, 'utf8');
  const resumed = await run(['--resume', first.agentId]);
  assert.equal(resumed.agentId, first.agentId);
  assert.equal(resumed.workerFailureCount, 0);
  assert.equal(resumed.workerResponses[0].name, 'implementer');
  markers = await readMarkers();
  assert.equal(markers.length, 2);
  checkMarker(markers[1]);
  assert.equal(markers[1].sessions, markers[0].sessions);
  const afterMap = JSON.parse(await readFile(mapFile, 'utf8'));
  assert.deepEqual(Object.keys(afterMap.sessions), ids);
  assert.equal(afterMap.sessions[ids[0]].sessionFile, transcript);
  const after = await readFile(transcript, 'utf8');
  assert.ok(after.startsWith(before) && after.length > before.length, 'resume must append to the original transcript');
  const store = JSON.parse(await readFile(join(root, 'ensemble-user', 'sessions', 'github.com', 'fixture', 'fixture', `${first.agentId}.json`), 'utf8'));
  assert.equal(store.workers.implementer.acpSessionId, ids[0]);
  assert.equal(store.workers.implementer.piWorkerHome, workerHome);
  assert.ok(requests >= 2, 'expected loopback model requests');
  console.log(`Packed CLI: worker attach, exit and resume passed (session ${ids[0]}).`);
} finally {
  if (server.listening) await new Promise((done) => server.close(done));
  if (process.env.SMOKE_KEEP_TMP === '1') console.log(`Fixture retained: ${root}`);
  else await rm(root, { recursive: true, force: true });
}
