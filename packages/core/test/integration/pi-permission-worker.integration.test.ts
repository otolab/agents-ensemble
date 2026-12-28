import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawnAcpProcess } from '../../src/acp/acp-process.js';
import { configurePiWorkerRuntime } from '../../src/acp/pi-runtime.js';
import { resolveWorkerAcpSpawn, resolvedAcpSpawnToOptions } from '../../src/acp/resolve-acp-spawn.js';
import { finalizeResolvedAcpSpawn } from '../../src/acp/validate-acp-preset-prerequisites.js';
import { PermissionPipeline } from '../../src/permission/permission-pipeline.js';
import { decodePermissionInputMetadata } from '../../src/permission/permission-input-frame.js';
import { createResolvePermissionTool } from '../../src/permission/resolve-permission-tool.js';
import { ConductorInbox } from '../../src/runtime/conductor-inbox.js';
import { getProjectTrust, setProjectTrust } from '../../src/project-trust.js';
import type { EnsembleConfig } from '../../src/config/types.js';
import { cleanupPiPermissionResources } from './helpers/pi-permission-cleanup.js';

const provider = 'permission-fixture';
const model = 'permission-model';

describe.skipIf(process.platform === 'win32')('builtin Pi permission via real ACP and loopback model', () => {
  let root = '';
  let server: Server | undefined;
  let client: Awaited<ReturnType<typeof spawnAcpProcess>> | undefined;
  afterEach(async () => {
    const resources = { client, server, root };
    client = undefined;
    server = undefined;
    root = '';
    await cleanupPiPermissionResources(resources);
    vi.unstubAllEnvs();
  });

  it.skipIf(!process.env.ENSEMBLE_TEST_FIXTURE_ROOT || !process.env.ENSEMBLE_TEST_CORE_STAGE)(
    'rejects inherited agentDir writes and commits in a linked worktree with default sandbox settings',
    async () => {
      const fixtureRoot = await realpath(process.env.ENSEMBLE_TEST_FIXTURE_ROOT!);
      const tempRoot = await realpath(tmpdir());
      const inside = (parent: string, child: string) => {
        const path = relative(parent, child);
        return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`));
      };
      if (inside(tempRoot, fixtureRoot) || inside(await realpath('/tmp'), fixtureRoot)) {
        throw new Error('fixture root must be outside shared temporary roots');
      }
      root = await mkdtemp(join(fixtureRoot, 'acp-case-'));
      const repo = join(root, 'repo');
      const cwd = join(root, 'linked');
      const agentDir = join(root, 'agent');
      const home = join(root, 'home');
      const template = join(root, 'git-template');
      await Promise.all([mkdir(repo), mkdir(agentDir), mkdir(home), mkdir(template)]);
      const gitEnv = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
      const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { env: gitEnv, encoding: 'utf8' });
      git('init', `--template=${template}`, repo);
      git('-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'initial');
      git('-C', repo, 'worktree', 'add', '-b', 'fixture', cwd);

      const commands = [
        'printf no > "$PI_CODING_AGENT_DIR/fixture-denied"',
        'git -c user.name=Fixture -c user.email=fixture@example.invalid commit --allow-empty -m fixture-commit',
      ];
      let requestCount = 0;
      const modelRequests: string[] = [];
      server = createServer((request, response) => {
        void (async () => {
          let body = '';
          for await (const chunk of request) body += String(chunk);
          modelRequests.push(body);
          const command = commands[requestCount++];
          const delta = command
            ? { tool_calls: [{ index: 0, id: `fixture-${requestCount}`, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command }) } }] }
            : { content: 'fixture complete' };
          const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason: command ? null : 'stop' }] };
          response.writeHead(200, { 'content-type': 'text/event-stream' });
          response.write(`data: ${JSON.stringify(chunk)}\n\n`);
          if (command) response.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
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
      const stage = process.env.ENSEMBLE_TEST_CORE_STAGE!;
      const runtime = await import(pathToFileURL(join(stage, 'dist/acp/pi-runtime.js')).href) as typeof import('../../src/acp/pi-runtime.js');
      const prerequisites = await import(pathToFileURL(join(stage, 'dist/acp/validate-acp-preset-prerequisites.js')).href) as typeof import('../../src/acp/validate-acp-preset-prerequisites.js');
      const resolved = runtime.configurePiWorkerRuntime(resolveWorkerAcpSpawn({ modelTag: 'default', defaultOptions: { defaultAcpCli: 'pi', env: {}, config } }), { repoRoot: cwd, issueNumber: 978, workerName: 'fixture', agentDir });
      const options = resolvedAcpSpawnToOptions(prerequisites.finalizeResolvedAcpSpawn(resolved), { cwd, env: { ...gitEnv, USERPROFILE: home, TMPDIR: tempRoot, PI_CODING_AGENT_DIR: agentDir, NODE_DISABLE_COMPILE_CACHE: '1', PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' } });
      const inbox = new ConductorInbox();
      const pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
      const tools = createResolvePermissionTool({ pipeline, inbox });
      const observed: string[] = [];
      const unexpected: string[] = [];
      inbox.subscribe(async (message) => {
        if (message.type !== 'permission.request') return;
        const outcome = pipeline.evaluate(message.id, message.workerId, message.request);
        if (outcome.status !== 'deferred') { unexpected.push('permission was not deferred'); inbox.fulfillPermission(message.id, outcome.decision); return; }
        const raw = message.request.raw as { toolCall?: { rawInput?: { title?: string } } };
        const title = raw.toolCall?.rawInput?.title ?? '';
        const normalizedTitle = title.replace(/\s+/gu, ' ');
        const command = commands.find((candidate) => normalizedTitle.includes(candidate.replace(/\s+/gu, ' ')));
        const option = message.request.options?.find((item) => item.name === 'Yes');
        if (!command || !option) {
          unexpected.push(title);
          await tools.resolve_permission.execute({ requestId: message.id, decision: 'cancelled' });
          return;
        }
        observed.push(command);
        await tools.resolve_permission.execute({ requestId: message.id, decision: 'select', optionId: option.optionId });
      });
      client = await spawnAcpProcess({ ...options, permissionHandler: inbox.createPermissionHandler('fixture') });
      await client.connect();
      const session = await client.newSession(cwd);
      const result = await client.prompt(session, 'Run the fixture tools.');
      expect(result.stopReason).toBe('end_turn');
      expect(unexpected).toEqual([]);
      expect(observed).toEqual(commands);
      expect(requestCount).toBe(3);
      expect(modelRequests[1]).toMatch(/operation not permitted|permission denied/i);
      expect(existsSync(join(agentDir, 'fixture-denied'))).toBe(false);
      expect(git('-C', cwd, 'log', '-1', '--format=%s').trim()).toBe('fixture-commit');
      expect(JSON.parse(await readFile(join(agentDir, 'pi-sandbox.json'), 'utf8'))).toEqual({ approvalMode: 'human' });
    }, 45_000,
  );

  it.each([
    { name: 'default policy asks', tool: 'bash', policy: null, response: 'deny', expectedRequests: 1, ran: false },
    { name: 'malformed policy asks', tool: 'bash', policy: '{invalid', response: 'deny', expectedRequests: 1, ran: false },
    { name: 'ask allow', tool: 'bash', policy: { '*': 'ask' }, response: 'allow', expectedRequests: 1, ran: true },
    { name: 'ask deny', tool: 'bash', policy: { '*': 'ask' }, response: 'deny', expectedRequests: 1, ran: false },
    { name: 'explicit No', tool: 'bash', policy: { '*': 'ask' }, response: 'no', expectedRequests: 1, ran: false },
    { name: 'session approval', tool: 'bash', policy: { '*': 'ask' }, response: 'session', expectedRequests: 1, ran: true },
    { name: 'cancelled', tool: 'bash', policy: { '*': 'ask' }, response: 'cancelled', expectedRequests: 1, ran: false },
    { name: 'unknown option', tool: 'bash', policy: { '*': 'ask' }, response: 'unknown', expectedRequests: 1, ran: false },
    { name: 'project write allow overrides global ask', tool: 'write', policy: null, projectPolicy: { write: 'allow' }, response: 'deny', expectedRequests: 0, ran: true },
    { name: 'write ask allow', tool: 'write', policy: null, response: 'allow', expectedRequests: 1, ran: true },
    { name: 'write ask deny', tool: 'write', policy: null, response: 'deny', expectedRequests: 1, ran: false },
    { name: 'edit ask allow', tool: 'edit', policy: null, response: 'allow', expectedRequests: 1, ran: true },
    { name: 'edit ask deny', tool: 'edit', policy: null, response: 'deny', expectedRequests: 1, ran: false },
    { name: 'tool deny', tool: 'write', policy: { '*': 'allow', write: 'deny' }, response: 'deny', expectedRequests: 0, ran: false },
    { name: 'bash deny', tool: 'bash', policy: { '*': 'allow', bash: { '*': 'deny' } }, response: 'deny', expectedRequests: 0, ran: false },
  ])('$name preserves the permission decision and file side effect', async (scenario) => {
    const { tool, policy, response, expectedRequests, ran } = scenario;
    root = await mkdtemp(join(tmpdir(), 'ensemble-pi-permission-integration-'));
    const cwd = join(root, 'work');
    const agentDir = join(root, 'agent');
    const home = join(root, 'home');
    const marker = join(cwd, 'marker.txt');
    await Promise.all([mkdir(cwd, { recursive: true }), mkdir(home, { recursive: true }), mkdir(join(agentDir, 'extensions/pi-permission-system'), { recursive: true })]);
    const userRoot = join(root, 'ensemble-user');
    vi.stubEnv('ENSEMBLE_USER_ROOT', userRoot);
    setProjectTrust(cwd, true, { userEnsembleRoot: userRoot });
    const policyPath = join(agentDir, 'extensions/pi-permission-system/config.json');
    if (policy !== null) {
      await writeFile(policyPath, typeof policy === 'string' ? policy : JSON.stringify({ permission: policy }));
    }
    if ('projectPolicy' in scenario) {
      const projectDir = join(cwd, '.pi/extensions/pi-permission-system');
      await mkdir(projectDir, { recursive: true });
      await writeFile(join(projectDir, 'config.json'), JSON.stringify({ permission: scenario.projectPolicy }));
    }
    let requestCount = 0;
    const command = 'printf fixture-marker > marker.txt';
    if (tool === 'edit') await writeFile(marker, 'before');
    const input = tool === 'bash' ? { command } : tool === 'edit'
      ? { path: marker, edits: [{ oldText: 'before', newText: 'fixture-marker' }] }
      : { path: marker, content: 'fixture-marker' };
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
    const resolved = configurePiWorkerRuntime(resolveWorkerAcpSpawn({ modelTag: 'default', defaultOptions: { defaultAcpCli: 'pi', env: {}, config } }), { repoRoot: cwd, projectTrusted: getProjectTrust(cwd, { userEnsembleRoot: userRoot }).trusted, issueNumber: 973, workerName: 'fixture', agentDir });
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
      expect(decodePermissionInputMetadata(raw)).toMatchObject({ status: 'available', toolName: tool, executionId: 'fixture-call', parent: { status: 'root' } });
      expect(raw.toolCall.rawInput.title).toMatch(new RegExp(`tool\\s*:\\s*${tool}\\b`, 'u'));
      expect(raw.toolCall.rawInput.title.replace(/\s+/gu, '')).toContain((tool === 'bash' ? command : marker).replace(/\s+/gu, ''));
      expect(raw.options[0]).toEqual({ name: 'Yes', optionId: 'choice-0', kind: 'allow_once' });
      const no = raw.options.find((option) => option.name === 'No');
      expect(no).toMatchObject({ kind: 'allow_once' });
      const outcome = response === 'cancelled' ? { outcome: 'cancelled' } : {
        outcome: 'selected', optionId: response === 'allow' ? 'choice-0' : response === 'deny' || response === 'no' ? no?.optionId : response === 'session' ? raw.options.find((option) => option.name.startsWith('Yes, allow bash '))?.optionId : 'unknown-fixture-id',
      };
      expect(fulfill).toHaveBeenCalledWith(expect.any(String), { outcome });
    }
    expect(existsSync(marker)).toBe(ran || tool === 'edit');
    if (ran || tool === 'edit') expect(await readFile(marker, 'utf8')).toBe(ran ? 'fixture-marker' : 'before');
    if (policy === null) expect(JSON.parse(await readFile(policyPath, 'utf8'))).toEqual({ permission: { '*': 'ask' }, authorizerChain: ['ensemble-model-judge'] });
    if (typeof policy === 'string') expect(await readFile(policyPath, 'utf8')).toBe(policy);
  }, 30000);
});
