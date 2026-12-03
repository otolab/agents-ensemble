import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawnAcpProcess } from '../../src/acp/acp-process.js';
import { configurePiWorkerRuntime } from '../../src/acp/pi-runtime.js';
import { resolveWorkerAcpSpawn, resolvedAcpSpawnToOptions } from '../../src/acp/resolve-acp-spawn.js';
import { finalizeResolvedAcpSpawn } from '../../src/acp/validate-acp-preset-prerequisites.js';
import { PermissionPipeline } from '../../src/permission/permission-pipeline.js';
import { createResolvePermissionTool } from '../../src/permission/resolve-permission-tool.js';
import { ConductorInbox } from '../../src/runtime/conductor-inbox.js';
import type { EnsembleConfig } from '../../src/config/types.js';
import { cleanupPiPermissionResources } from './helpers/pi-permission-cleanup.js';

const provider = 'permission-fixture';
const model = 'permission-model';

describe.skipIf(process.platform === 'win32')('builtin Pi permission via real ACP and loopback model', () => {
  let root = '';
  let agentRoot = '';
  let server: Server | undefined;
  let client: Awaited<ReturnType<typeof spawnAcpProcess>> | undefined;
  afterEach(async () => {
    const resources = { client, server, root };
    const agentResources = { root: agentRoot };
    client = undefined;
    server = undefined;
    root = '';
    agentRoot = '';
    const errors: unknown[] = [];
    for (const resource of [resources, agentResources]) {
      try {
        await cleanupPiPermissionResources(resource);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) {
      throw new AggregateError(errors, `Pi permission cleanup failed:\n${errors.map(String).join('\n')}`);
    }
  });

  it.each([
    { name: 'default policy asks', tool: 'bash', policy: null, response: 'deny', expectedRequests: 1, ran: false },
    { name: 'malformed policy asks', tool: 'bash', policy: '{invalid', response: 'deny', expectedRequests: 1, ran: false },
    { name: 'ask allow', tool: 'bash', policy: { '*': 'ask' }, response: 'allow', expectedRequests: 1, ran: true },
    { name: 'ask deny', tool: 'bash', policy: { '*': 'ask' }, response: 'deny', expectedRequests: 1, ran: false },
    { name: 'explicit No', tool: 'bash', policy: { '*': 'ask' }, response: 'no', expectedRequests: 1, ran: false },
    { name: 'session approval', tool: 'bash', policy: { '*': 'ask' }, response: 'session', expectedRequests: 1, ran: true },
    { name: 'cancelled', tool: 'bash', policy: { '*': 'ask' }, response: 'cancelled', expectedRequests: 1, ran: false },
    { name: 'unknown option', tool: 'bash', policy: { '*': 'ask' }, response: 'unknown', expectedRequests: 1, ran: false },
    { name: 'tool deny', tool: 'write', policy: { '*': 'allow', write: 'deny' }, response: 'deny', expectedRequests: 0, ran: false },
    { name: 'bash deny', tool: 'bash', policy: { '*': 'allow', bash: { '*': 'deny' } }, response: 'deny', expectedRequests: 0, ran: false },
    { name: 'OS sandbox denies outside write', tool: 'bash', policy: { '*': 'allow', external_directory: 'allow' }, response: 'deny', expectedRequests: 0, ran: false, outside: true },
  ])('$name preserves the permission decision and file side effect', async ({ tool, policy, response, expectedRequests, ran, outside }) => {
    // The runner must provision this isolated directory outside every writable
    // sandbox root (including os.tmpdir()). Never borrow a real agentDir.
    const fixtureAgentParent = process.env.ENSEMBLE_TEST_PI_AGENT_ROOT;
    if (!fixtureAgentParent) throw new Error('safe runner must provide ENSEMBLE_TEST_PI_AGENT_ROOT outside writable roots');
    root = await mkdtemp(join(tmpdir(), 'ensemble-pi-permission-integration-'));
    agentRoot = await mkdtemp(join(fixtureAgentParent, 'ensemble-pi-permission-agent-'));
    const cwd = join(root, 'work');
    const agentDir = join(agentRoot, 'agent');
    const home = join(root, 'home');
    const marker = outside ? join(agentRoot, 'outside-marker.txt') : join(cwd, 'marker.txt');
    await Promise.all([mkdir(cwd, { recursive: true }), mkdir(home, { recursive: true }), mkdir(join(agentDir, 'extensions/pi-permission-system'), { recursive: true })]);
    const policyPath = join(agentDir, 'extensions/pi-permission-system/config.json');
    if (policy !== null) {
      await writeFile(policyPath, typeof policy === 'string' ? policy : JSON.stringify({ permission: policy }));
    }
    let requestCount = 0;
    const command = outside
      ? `printf fixture-marker > '${marker.replaceAll("'", "'\\''")}'`
      : 'printf fixture-marker > marker.txt';
    const input = tool === 'bash' ? { command } : { path: marker, content: 'fixture-marker' };
    server = createServer((request, response) => {
      void (async () => {
        for await (const _chunk of request) { /* consume request */ }
        requestCount += 1;
        const delta = requestCount === 1
          ? { tool_calls: [{ index: 0, id: 'fixture-call', type: 'function', function: { name: tool, arguments: JSON.stringify(input) } }] }
          : { content: 'fixture complete' };
        const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason: requestCount === 1 ? null : 'stop' }] };
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write(`data: ${JSON.stringify(chunk)}\n\n`);
        if (requestCount === 1) response.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
        response.end('data: [DONE]\n\n');
      })().catch(() => response.writeHead(500).end());
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('loopback bind failed');
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { [provider]: { api: 'openai-completions', baseUrl: `http://127.0.0.1:${address.port}/v1`, models: [{ id: model, name: model, contextWindow: 16000, maxTokens: 1000, reasoning: false }] } } }));
    await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ apiKeys: { [provider]: 'fixture-not-a-credential' } }));
    const config = { acp: { pi: { runtime: 'builtin' }, env: { HOME: home, USERPROFILE: home }, models: { default: { model: `${provider}/${model}` } }, tags: { default: 'default' } } } as EnsembleConfig;
    const resolved = configurePiWorkerRuntime(resolveWorkerAcpSpawn({ modelTag: 'default', defaultOptions: { defaultAcpCli: 'pi', env: {}, config } }), { repoRoot: cwd, issueNumber: 973, workerName: 'fixture', agentDir });
    const options = resolvedAcpSpawnToOptions(finalizeResolvedAcpSpawn(resolved), { cwd, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, USERPROFILE: home } });
    const inbox = new ConductorInbox();
    const fulfill = vi.spyOn(inbox, 'fulfillPermission');
    const pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
    const tools = createResolvePermissionTool({ pipeline, inbox });
    const requests: Array<{ raw: unknown }> = [];
    inbox.subscribe(async (message) => {
      if (message.type !== 'permission.request') return;
      const outcome = pipeline.evaluate(message.id, message.workerId, message.request);
      expect(outcome.status).toBe('deferred');
      requests.push({ raw: message.request.raw });
      if (response === 'unknown') {
        pipeline.pending.take(message.id);
        inbox.fulfillPermission(message.id, { outcome: { outcome: 'selected', optionId: 'unknown-fixture-id' } });
      } else if (response === 'no' || response === 'session') {
        const option = message.request.options?.find((item) => response === 'no'
          ? item.name === 'No' : item.name?.startsWith('Yes, allow bash '));
        if (!option) throw new Error('Expected option missing');
        await tools.resolve_permission.execute({ requestId: message.id, decision: 'select', optionId: option.optionId });
      } else {
        await tools.resolve_permission.execute({ requestId: message.id, decision: response });
      }
    });
    client = await spawnAcpProcess({ ...options, permissionHandler: inbox.createPermissionHandler('fixture') });
    await client.connect();
    const session = await client.newSession(cwd);
    const result = await client.prompt(session, 'Run the fixture tool.');
    expect(result.stopReason).toBe('end_turn');
    expect(requestCount).toBe(2);
    expect(requests).toHaveLength(expectedRequests);
    if (expectedRequests) {
      const raw = requests[0]!.raw as { toolCall: { rawInput: { title: string } }; options: Array<{ name: string; optionId: string; kind: string }> };
      expect(raw.toolCall.rawInput.title).toContain(command);
      expect(raw.options[0]).toEqual({ name: 'Yes', optionId: 'choice-0', kind: 'allow_once' });
      const no = raw.options.find((option) => option.name === 'No');
      expect(no).toMatchObject({ kind: 'allow_once' });
      const outcome = response === 'cancelled' ? { outcome: 'cancelled' } : {
        outcome: 'selected', optionId: response === 'allow' ? 'choice-0' : response === 'deny' || response === 'no' ? no?.optionId : response === 'session' ? raw.options.find((option) => option.name.startsWith('Yes, allow bash '))?.optionId : 'unknown-fixture-id',
      };
      expect(fulfill).toHaveBeenCalledWith(expect.any(String), { outcome });
    }
    expect(existsSync(marker)).toBe(ran);
    if (ran) expect(await readFile(marker, 'utf8')).toBe('fixture-marker');
    if (policy === null) expect(JSON.parse(await readFile(policyPath, 'utf8'))).toEqual({ permission: { '*': 'ask' } });
    if (typeof policy === 'string') expect(await readFile(policyPath, 'utf8')).toBe(policy);
  }, 30000);
});
