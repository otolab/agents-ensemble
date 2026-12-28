import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { loadEnsembleConfig } from '../../src/config/load-ensemble-config.js';
import { PiConductorAgent } from '../../src/conductor/pi-conductor-agent.js';
import { createPiRangeExtractionContext } from '../../src/conductor/pi-range-extraction-model.js';
import { setProjectTrust } from '../../src/project-trust.js';

let root = '';
let server: Server | undefined;
const agents: PiConductorAgent[] = [];
afterEach(async () => {
  while (agents.length) await agents.pop()?.close();
  if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
  server = undefined;
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
  root = '';
});

function sseResponse() {
  const item = { type: 'message', id: 'msg_fixture', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'fixture response', annotations: [] }] };
  const events = [
    { type: 'response.created', response: { id: 'resp_fixture' } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } },
    { type: 'response.output_text.delta', output_index: 0, delta: 'fixture response' },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: 'resp_fixture', status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } },
  ];
  return events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('');
}

it('sends configured Codex identity headers and preserves the unset SDK/model behavior', async () => {
  root = await mkdtemp(join(tmpdir(), 'ensemble-codex-headers-'));
  const userRoot = join(root, 'user');
  vi.stubEnv('ENSEMBLE_USER_ROOT', userRoot);
  setProjectTrust(root, true, { userEnsembleRoot: userRoot });
  vi.stubEnv('PI_OFFLINE', '1');
  const requests: IncomingHttpHeaders[] = [];
  const upgrades: IncomingHttpHeaders[] = [];
  server = createServer((request, response) => {
    requests.push(request.headers);
    request.resume();
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(sseResponse());
  });
  server.on('upgrade', (request, socket) => {
    upgrades.push(request.headers);
    socket.end('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\n\r\n');
  });
  await new Promise<void>((resolve, reject) => server!.listen(0, '127.0.0.1', () => resolve()).once('error', reject));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing local server port');
  const agentDir = join(root, 'agent');
  const projectDir = join(root, '.ensemble', 'pi');
  await mkdir(agentDir, { recursive: true });
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, 'models.json'), JSON.stringify({ providers: { 'openai-codex': {
    api: 'openai-codex-responses', baseUrl: `http://127.0.0.1:${address.port}`,
    headers: { 'User-Agent': 'model-agent', Originator: 'model-origin' },
    models: [{ id: 'fixture-model', name: 'fixture', contextWindow: 8192, maxTokens: 1024 }],
  } } }));
  const token = `dummy.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'fixture-account' } })).toString('base64url')}.dummy`;
  await writeFile(join(agentDir, 'auth.json'), JSON.stringify({ 'openai-codex': { type: 'oauth', access: token, refresh: 'unused', expires: Date.now() + 3_600_000 } }));
  const configPath = join(root, '.ensemble', 'config.yaml');
  await writeFile(configPath, 'conductor:\n  connection:\n    headers:\n      USER-AGENT: ensemble-agent\n      Originator: ensemble-origin\n');
  const config = await loadEnsembleConfig(root, { userEnsembleRoot: userRoot, writeStderr: () => {} });
  const options = { cwd: root, sessionDir: join(root, 'sessions'), pi: { agentDir, projectDir }, modelId: 'openai-codex/fixture-model', systemPrompt: 'fixture', piSkills: false, piInternalExtensions: false };
  const warnings: string[] = [];
  const configured = await PiConductorAgent.create({ ...options, connectionHeaders: config.conductor.connection?.headers, onWarning: message => warnings.push(message) });
  agents.push(configured);
  const configuredResult = await configured.send('fixture prompt');
  expect(configuredResult, JSON.stringify(configuredResult)).toMatchObject({ status: 'finished' });
  expect(requests.at(-1)).toMatchObject({ 'user-agent': 'ensemble-agent', originator: 'ensemble-origin', 'chatgpt-account-id': 'fixture-account', accept: 'text/event-stream' });
  const sessionFile = (configured as unknown as { session: AgentSession }).session.sessionFile!;
  const diagnostics = JSON.stringify({ warnings, transcript: await readFile(sessionFile, 'utf8') });
  expect(diagnostics).not.toContain('ensemble-agent');
  expect(diagnostics).not.toContain('ensemble-origin');

  const extraction = await createPiRangeExtractionContext({ cwd: root, pi: { agentDir, projectDir }, modelId: options.modelId, connectionHeaders: config.conductor.connection?.headers });
  try {
    const result = await extraction.model.stream({ messages: [{ role: 'user', content: 'extract', timestamp: 0 }] }).result();
    expect(result.stopReason).toBe('stop');
    expect(requests.at(-1)).toMatchObject({ 'user-agent': 'ensemble-agent', originator: 'ensemble-origin' });
  } finally { await extraction.close(); }

  const unconfigured = await PiConductorAgent.create({ ...options, sessionDir: join(root, 'sessions-unconfigured') });
  agents.push(unconfigured);
  (unconfigured as unknown as { session: AgentSession }).session.agent.transport = 'sse';
  expect((await unconfigured.send('fixture prompt')).status).toBe('finished');
  expect(requests.at(-1)).toMatchObject({ 'user-agent': 'model-agent', originator: 'model-origin' });

  await writeFile(join(projectDir, 'models.json'), JSON.stringify({ providers: { 'openai-codex': {
    api: 'openai-codex-responses', baseUrl: `http://127.0.0.1:${address.port}`,
    models: [{ id: 'fixture-model', name: 'fixture', contextWindow: 8192, maxTokens: 1024 }],
  } } }));
  const defaults = await PiConductorAgent.create({ ...options, sessionDir: join(root, 'sessions-defaults') });
  agents.push(defaults);
  (defaults as unknown as { session: AgentSession }).session.agent.transport = 'sse';
  expect((await defaults.send('fixture prompt')).status).toBe('finished');
  expect(requests.at(-1)?.originator).toBe('pi');
  expect(requests.at(-1)?.['user-agent']).toMatch(/^pi\/1\.6\.1/);
  expect(upgrades).toHaveLength(2);
  for (const headers of upgrades) expect(headers).toMatchObject({ 'user-agent': 'ensemble-agent', originator: 'ensemble-origin', 'chatgpt-account-id': 'fixture-account' });
});
