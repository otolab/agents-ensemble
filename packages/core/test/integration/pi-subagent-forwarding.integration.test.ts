import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { mkdtemp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { spawnAcpProcess } from '../../src/acp/acp-process.js';
import type { AcpClient } from '../../src/acp/acp-client.js';
import type { PermissionDecision, SessionUpdateNotification } from '../../src/acp/types.js';
import { configurePiWorkerRuntime, resolveBundledPiSandboxExtensionPath } from '../../src/acp/pi-runtime.js';
import { resolveWorkerAcpSpawn, resolvedAcpSpawnToOptions } from '../../src/acp/resolve-acp-spawn.js';
import { finalizeResolvedAcpSpawn } from '../../src/acp/validate-acp-preset-prerequisites.js';
import type { EnsembleConfig } from '../../src/config/types.js';
import { PermissionPipeline } from '../../src/permission/permission-pipeline.js';
import type { PermissionRequest } from '../../src/permission/permission-request.js';
import { createResolvePermissionTool } from '../../src/permission/resolve-permission-tool.js';
import { ConductorInbox } from '../../src/runtime/conductor-inbox.js';
import { cleanupPiPermissionResources, removePiPermissionRoot } from './helpers/pi-permission-cleanup.js';

const provider = 'forwarding-fixture';
const model = 'forwarding-model';

type OwnedClient = { client: AcpClient; sessionStarted: boolean; piPid?: number };
type ForwardingLog = { event?: string; requestId?: string; requesterSessionId?: string; targetSessionId?: string; links?: string[] };

async function deadline<T>(promise: Promise<T>, label: string, ms = 15_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`Timed out: ${label}`)), ms); }),
  ]).finally(() => { if (timer) clearTimeout(timer); });
}

async function poll<T>(read: () => Promise<T | undefined>, label: string, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out: ${label}`);
}

async function readIfPresent(path: string): Promise<string | undefined> {
  try { return await readFile(path, 'utf8'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function pidIsAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

class ForwardingFixture {
  readonly inbox = new ConductorInbox();
  readonly pipeline = new PermissionPipeline({ policy: { allowReadOnlyTools: false } });
  readonly tools = createResolvePermissionTool({ pipeline: this.pipeline, inbox: this.inbox });
  readonly requests: Array<{ id: string; request: PermissionRequest; status: string; decision?: PermissionDecision }> = [];
  readonly owned: OwnedClient[] = [];
  root = '';
  cwd = '';
  marker = '';
  agentDir = '';
  sessionDir = '';
  server?: Server;
  parent?: OwnedClient;
  child?: OwnedClient;
  parentSession = '';
  childSession = '';
  childLocalRequests = 0;
  modelRequests = 0;
  judgeRequests = 0;

  async setup(options: { judge?: boolean } = {}): Promise<void> {
    // process.cwd() is packages/core: every fixture write stays in this worktree.
    this.root = await mkdtemp(join(process.cwd(), '.i994-forward-'));
    this.cwd = join(this.root, 'work');
    this.marker = join(this.cwd, 'marker.txt');
    this.agentDir = join(this.root, 'agent');
    const home = join(this.root, 'home');
    await Promise.all(['work', 'home', 'parent-storage', 'child-storage', 'child-b-storage', 'tmp', 'cache', 'config', 'data', 'state'].map((name) => mkdir(join(this.root, name), { recursive: true })));
    await mkdir(join(this.agentDir, 'extensions/pi-permission-system'), { recursive: true });
    await writeFile(join(this.agentDir, 'extensions/pi-permission-system/config.json'), JSON.stringify({ permission: { '*': 'ask' }, permissionReviewLog: true, ...(options.judge ? { authorizerChain: ['ensemble-model-judge'] } : {}) }));
    if (options.judge) {
      await mkdir(join(this.agentDir, 'extensions/ensemble-model-judge'), { recursive: true });
      await writeFile(join(this.agentDir, 'extensions/ensemble-model-judge/config.json'), JSON.stringify({ provider, model: 'judge' }));
    }
    this.server = createServer((request, response) => {
      void (async () => {
        let body = ''; for await (const chunk of request) body += String(chunk);
        if ((JSON.parse(body) as { model?: string }).model === 'judge') {
          this.judgeRequests += 1;
          const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'judge', choices: [{ index: 0, delta: { content: JSON.stringify({ risk_level: 'low', user_authorization: 'unknown', rationale: 'Fixture reason.', outcome: 'allow' }) }, finish_reason: 'stop' }] };
          response.writeHead(200, { 'content-type': 'text/event-stream' });
          response.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
          return;
        }
        this.modelRequests += 1;
        const first = this.modelRequests % 2 === 1;
        const operation = Math.ceil(this.modelRequests / 2);
        const content = operation === 1 ? 'forwarded-marker' : `forwarded-marker-${operation}`;
        const delta = first
          ? { tool_calls: [{ index: 0, id: `forwarded-write-${operation}`, type: 'function', function: { name: 'write', arguments: JSON.stringify({ path: this.marker, content }) } }] }
          : { content: 'fixture complete' };
        const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason: first ? null : 'stop' }] };
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write(`data: ${JSON.stringify(chunk)}\n\n`);
        if (first) response.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
        response.end('data: [DONE]\n\n');
      })().catch(() => response.writeHead(500).end());
    });
    this.server.listen(0, '127.0.0.1');
    await deadline(once(this.server, 'listening'), 'model server');
    const address = this.server.address();
    if (!address || typeof address === 'string') throw new Error('loopback bind failed');
    await writeFile(join(this.agentDir, 'models.json'), JSON.stringify({ providers: { [provider]: { api: 'openai-completions', baseUrl: `http://127.0.0.1:${address.port}/v1`, models: [model, 'judge'].map((id) => ({ id, name: id, contextWindow: 16000, maxTokens: 1000, reasoning: false })) } } }));
    const observer = join(this.root, 'observe-owners.mjs');
    await writeFile(observer, `import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
export default function(pi) {
  pi.on('session_start', () => writeFileSync(join(process.env.I1000_OWNER_ROOT, String(process.pid)), JSON.stringify(pi.getAllTools().filter(t => ['bash', 'write', 'edit'].includes(t.name)))));
}`);
    await writeFile(join(this.agentDir, 'settings.json'), JSON.stringify({ apiKeys: { [provider]: 'fixture-not-a-credential' }, extensions: [observer] }));
    this.inbox.subscribe((message) => {
      if (message.type !== 'permission.request') return;
      const outcome = this.pipeline.evaluate(message.id, message.workerId, message.request);
      this.requests.push({ id: message.id, request: message.request, status: outcome.status, ...(outcome.status === 'resolved' ? { decision: outcome.decision } : {}) });
      if (outcome.status === 'resolved') this.inbox.fulfillPermission(message.id, outcome.decision);
    });
    this.parent = await this.start('parent', home);
    this.parentSession = await this.newSession(this.parent);
    this.child = await this.start('child', home);
    this.childSession = await this.newSession(this.child);
  }

  async start(role: 'parent' | 'child' | 'child-b', home: string): Promise<OwnedClient> {
    const config = { acp: { pi: { runtime: 'builtin' }, env: { HOME: home, USERPROFILE: home }, models: { default: { model: `${provider}/${model}` } }, tags: { default: 'default' } } } as EnsembleConfig;
    const resolved = configurePiWorkerRuntime(resolveWorkerAcpSpawn({ modelTag: 'default', defaultOptions: { defaultAcpCli: 'pi', env: {}, config } }), { repoRoot: this.cwd, storageRepoRoot: join(this.root, `${role}-storage`), issueNumber: 994, workerName: role, agentDir: this.agentDir });
    const baseEnv = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, USERPROFILE: home, TMPDIR: join(this.root, 'tmp'), XDG_CACHE_HOME: join(this.root, 'cache'), XDG_CONFIG_HOME: join(this.root, 'config'), XDG_DATA_HOME: join(this.root, 'data'), XDG_STATE_HOME: join(this.root, 'state'), NODE_DISABLE_COMPILE_CACHE: '1' };
    const options = resolvedAcpSpawnToOptions(finalizeResolvedAcpSpawn(resolved), { cwd: this.cwd, env: baseEnv });
    options.env = { ...options.env, I1000_OWNER_ROOT: this.root };
    if (role === 'parent') {
      this.sessionDir = options.env?.PI_CODING_AGENT_SESSION_DIR ?? '';
      if (!this.sessionDir) throw new Error('parent session directory missing');
    } else {
      options.env = { ...options.env, PI_CODING_AGENT_SESSION_DIR: this.sessionDir, PI_SUBAGENT_PARENT_SESSION: this.parentSession };
    }
    const client = await spawnAcpProcess({ ...options, permissionHandler: role === 'parent' ? this.inbox.createPermissionHandler('parent') : async () => {
      this.childLocalRequests += 1;
      return { outcome: { outcome: 'cancelled' } };
    } });
    const owned = { client, sessionStarted: false };
    this.owned.push(owned);
    await deadline(client.connect(), `${role} connect`);
    return owned;
  }

  async newSession(owned: OwnedClient): Promise<string> {
    owned.sessionStarted = true;
    const session = await deadline(owned.client.newSession(this.cwd), 'new session');
    const path = join(this.sessionDir, 'permission-forwarding', 'serving', `${encodeURIComponent(session)}.json`);
    const heartbeat = await poll(async () => {
      const raw = await readIfPresent(path);
      if (!raw) return undefined;
      const value = JSON.parse(raw) as { sessionId?: string; pid?: number };
      if (value.sessionId !== session || !Number.isSafeInteger(value.pid) || value.pid! <= 0) throw new Error('invalid heartbeat or session ID mismatch');
      return value;
    }, `heartbeat for ${session}`);
    owned.piPid = heartbeat.pid;
    if (!pidIsAlive(owned.piPid!)) throw new Error('heartbeat Pi process is not alive');
    const owners = JSON.parse(await readFile(join(this.root, String(owned.piPid)), 'utf8')) as Array<{ name: string; sourceInfo: { path: string } }>;
    expect(owners.map((tool) => tool.name).sort()).toEqual(['bash', 'edit', 'write']);
    const sandbox = await realpath(resolveBundledPiSandboxExtensionPath());
    for (const owner of owners) expect(await realpath(owner.sourceInfo.path)).toBe(sandbox);
    return session;
  }

  async logs(): Promise<ForwardingLog[]> {
    const path = join(this.agentDir, 'extensions/pi-permission-system/logs/pi-permission-system-permission-review.jsonl');
    const raw = await readIfPresent(path);
    return raw ? raw.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as ForwardingLog) : [];
  }

  async forwardedRequest(): Promise<{ id: string; request: PermissionRequest; status: string }> {
    const request = await poll(async () => this.requests[0], 'parent permission request');
    expect(this.requests).toHaveLength(1);
    expect(request.status).toBe('deferred');
    const raw = request.request.raw as { toolCall?: { rawInput?: { title?: string } } };
    expect(raw.toolCall?.rawInput?.title).toContain('Permission Required (Subagent)');
    expect(this.childLocalRequests).toBe(0);
    const created = await poll(async () => (await this.logs()).find((entry) => entry.event === 'forwarded_permission.request_created' && entry.requesterSessionId === this.childSession && entry.targetSessionId === this.parentSession), 'forwarding request log');
    if (!created.requestId) throw new Error('forwarded request log has no requestId');
    await poll(async () => (await this.logs()).find((entry) => entry.event === 'forwarded_permission.prompted' && entry.requestId === created.requestId), 'parent forwarding prompt log');
    return request;
  }

  async closeAndConfirm(owned: OwnedClient): Promise<void> {
    await deadline(owned.client.close(), 'ACP close', 12_000);
    const child = owned.client.childProcess;
    if (child && child.pid !== undefined && child.exitCode === null && child.signalCode === null) throw new Error(`ACP process ${child.pid} still running`);
    if (owned.sessionStarted && !owned.piPid) throw new Error('Pi PID was not observed; cannot confirm exit');
    if (owned.piPid) await poll(async () => pidIsAlive(owned.piPid!) ? undefined : true, `Pi PID ${owned.piPid} exit`, 3_000);
  }

  async cleanup(): Promise<void> {
    const errors: unknown[] = [];
    for (const owned of [...this.owned].reverse()) {
      try { await deadline(owned.client.close(), 'ACP close', 12_000); } catch (error) { errors.push(error); }
    }
    try {
      await deadline(this.inbox.drain(), 'inbox drain', 3_000);
      this.pipeline.denyPendingForWorker(this.inbox, 'parent');
      if (this.inbox.pendingPermissionCount !== 0) throw new Error('permission waiter remains');
    } catch (error) { errors.push(error); }
    try { await deadline(cleanupPiPermissionResources({ server: this.server, root: '' }), 'model server close', 3_000); } catch (error) { errors.push(error); }
    for (const owned of this.owned) {
      try {
        const child = owned.client.childProcess;
        if (child && child.pid !== undefined && child.exitCode === null && child.signalCode === null) throw new Error(`ACP process ${child.pid} still running`);
        if (owned.sessionStarted && !owned.piPid) throw new Error('Pi PID was not observed; cannot confirm exit');
        if (owned.piPid) await poll(async () => pidIsAlive(owned.piPid!) ? undefined : true, `Pi PID ${owned.piPid} exit`, 3_000);
      } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, `Cleanup unconfirmed; retained ${this.root}`);
    if (this.root) await removePiPermissionRoot(this.root);
  }
}

function completedTool(updates: SessionUpdateNotification[], id: string): boolean {
  return updates.some(({ update }) => update?.sessionUpdate === 'tool_call_update' && update.toolCallId === id && update.status === 'completed');
}

describe.skipIf(process.platform === 'win32')('real subagent permission forwarding via ACP', () => {
  it('forwards to the idle parent and applies its public Yes response', async () => {
    const f = new ForwardingFixture();
    try {
      await f.setup();
      const prompt = f.child!.client.prompt(f.childSession, 'Run the fixture write.').then((result) => ({ result }), (error: unknown) => ({ error }));
      const request = await f.forwardedRequest();
      const yes = request.request.options?.find((option) => option.name === 'Yes');
      if (!yes) throw new Error('Yes option missing');
      await f.tools.resolve_permission.execute({ requestId: request.id, decision: 'select', optionId: yes.optionId });
      const outcome = await deadline(prompt, 'child prompt');
      if ('error' in outcome) throw outcome.error;
      expect(outcome.result.stopReason).toBe('end_turn');
      expect(await readFile(f.marker, 'utf8')).toBe('forwarded-marker');
      expect(f.childLocalRequests).toBe(0);
      expect(f.requests).toHaveLength(1);
      const logs = await f.logs();
      const created = logs.find((entry) => entry.event === 'forwarded_permission.request_created' && entry.requesterSessionId === f.childSession && entry.targetSessionId === f.parentSession);
      expect(logs.some((entry) => entry.event === 'forwarded_permission.approved' && entry.requestId === created?.requestId)).toBe(true);
      expect(logs.some((entry) => entry.event === 'forwarded_permission.response_received' && entry.requestId === created?.requestId)).toBe(true);
    } finally { await f.cleanup(); }
  }, 60_000);

  it('defers a forwarded ask without invoking the configured judge', async () => {
    const f = new ForwardingFixture();
    try {
      await f.setup({ judge: true });
      const prompt = f.child!.client.prompt(f.childSession, 'Run the fixture write.').then((result) => ({ result }), (error: unknown) => ({ error }));
      const request = await f.forwardedRequest();
      expect(f.judgeRequests).toBe(0);
      const logs = await f.logs();
      const created = logs.find((entry) => entry.event === 'forwarded_permission.request_created' && entry.requesterSessionId === f.childSession && entry.targetSessionId === f.parentSession);
      expect(created?.requestId).toBeTruthy();
      expect(logs.some((entry) => entry.event === 'authorizer_chain_delegated' && entry.requestId === created?.requestId && entry.links?.includes('ensemble-model-judge'))).toBe(true);
      expect(logs.some((entry) => entry.event === 'authorizer_chain_resolved' && entry.requestId === created?.requestId && entry.links?.includes('ensemble-model-judge'))).toBe(true);
      const yes = request.request.options?.find((option) => option.name === 'Yes');
      if (!yes) throw new Error('Yes option missing');
      await f.tools.resolve_permission.execute({ requestId: request.id, decision: 'select', optionId: yes.optionId });
      const outcome = await deadline(prompt, 'child prompt');
      if ('error' in outcome) throw outcome.error;
      expect(outcome.result.stopReason).toBe('end_turn');
      expect(await readFile(f.marker, 'utf8')).toBe('forwarded-marker');
      expect(f.judgeRequests).toBe(0);
      expect(f.childLocalRequests).toBe(0);
    } finally { await f.cleanup(); }
  }, 60_000);

  it('keeps a session grant in child A without granting child B or the parent', async () => {
    const f = new ForwardingFixture();
    try {
      await f.setup();
      const updatesA1: SessionUpdateNotification[] = [];
      const first = f.child!.client.prompt(f.childSession, 'Run the first fixture write.', (update) => updatesA1.push(update)).then((result) => ({ result }), (error: unknown) => ({ error }));
      const request = await f.forwardedRequest();
      const sessionOption = request.request.options?.find((option) => option.name === 'Yes, for this session' || /^Yes, allow .+ for this session$/u.test(option.name ?? ''));
      if (!sessionOption) throw new Error('session approval option missing');
      await f.tools.resolve_permission.execute({ requestId: request.id, decision: 'select', optionId: sessionOption.optionId });
      const firstOutcome = await deadline(first, 'first child A prompt');
      if ('error' in firstOutcome) throw firstOutcome.error;
      expect(firstOutcome.result.stopReason).toBe('end_turn');
      expect(completedTool(updatesA1, 'forwarded-write-1')).toBe(true);
      expect(await readFile(f.marker, 'utf8')).toBe('forwarded-marker');
      expect(f.requests).toHaveLength(2);
      const scope = f.requests[1]!;
      expect(scope.status).toBe('resolved');
      const scopeRaw = scope.request.raw as { toolCall?: { rawInput?: { title?: string } } };
      expect(scopeRaw.toolCall?.rawInput?.title).toBe('Permission Required (Subagent)\nApply this session grant to:');
      const subagent = scope.request.options?.filter((option) => option.name === 'This subagent only' || /^This subagent \('.+'\) only$/u.test(option.name ?? '')) ?? [];
      expect(subagent).toHaveLength(1);
      expect(scope.decision).toEqual({ outcome: { outcome: 'selected', optionId: subagent[0]!.optionId } });

      const beforeSecond = f.requests.length;
      const localBeforeSecond = f.childLocalRequests;
      const updatesA2: SessionUpdateNotification[] = [];
      const second = await deadline(f.child!.client.prompt(f.childSession, 'Run the second fixture write.', (update) => updatesA2.push(update)), 'second child A prompt');
      expect(second.stopReason).toBe('end_turn');
      expect(completedTool(updatesA2, 'forwarded-write-2')).toBe(true);
      expect(await readFile(f.marker, 'utf8')).toBe('forwarded-marker-2');
      expect(f.requests).toHaveLength(beforeSecond);
      expect(f.childLocalRequests).toBe(localBeforeSecond);
      await f.closeAndConfirm(f.child!);

      const childB = await f.start('child-b', join(f.root, 'home'));
      const sessionB = await f.newSession(childB);
      expect(sessionB).not.toBe(f.childSession);
      const beforeB = f.requests.length;
      const third = childB.client.prompt(sessionB, 'Run the third fixture write.').then((result) => ({ result }), (error: unknown) => ({ error }));
      const requestB = await poll(async () => f.requests[beforeB], 'child B permission');
      expect(requestB.status).toBe('deferred');
      const rawB = requestB.request.raw as { toolCall?: { rawInput?: { title?: string } } };
      expect(rawB.toolCall?.rawInput?.title).toContain('Permission Required (Subagent)');
      await poll(async () => (await f.logs()).find((entry) => entry.event === 'forwarded_permission.request_created' && entry.requesterSessionId === sessionB && entry.targetSessionId === f.parentSession), 'child B forwarding log');
      const noB = requestB.request.options?.find((option) => option.name === 'No');
      if (!noB) throw new Error('child B No option missing');
      await f.tools.resolve_permission.execute({ requestId: requestB.id, decision: 'select', optionId: noB.optionId });
      const thirdOutcome = await deadline(third, 'child B prompt');
      if ('error' in thirdOutcome) throw thirdOutcome.error;
      expect(thirdOutcome.result.stopReason).toBe('end_turn');
      expect(await readFile(f.marker, 'utf8')).toBe('forwarded-marker-2');
      expect(f.requests).toHaveLength(beforeB + 1);
      await f.closeAndConfirm(childB);

      const beforeParent = f.requests.length;
      const fourth = f.parent!.client.prompt(f.parentSession, 'Run the fourth fixture write.').then((result) => ({ result }), (error: unknown) => ({ error }));
      const parentRequest = await poll(async () => f.requests[beforeParent], 'parent permission');
      expect(parentRequest.status).toBe('deferred');
      const parentRaw = parentRequest.request.raw as { toolCall?: { rawInput?: { title?: string } } };
      expect(parentRaw.toolCall?.rawInput?.title).toContain('Permission Required');
      expect(parentRaw.toolCall?.rawInput?.title).not.toContain('Permission Required (Subagent)');
      const noParent = parentRequest.request.options?.find((option) => option.name === 'No');
      if (!noParent) throw new Error('parent No option missing');
      await f.tools.resolve_permission.execute({ requestId: parentRequest.id, decision: 'select', optionId: noParent.optionId });
      const fourthOutcome = await deadline(fourth, 'parent prompt');
      if ('error' in fourthOutcome) throw fourthOutcome.error;
      expect(fourthOutcome.result.stopReason).toBe('end_turn');
      expect(await readFile(f.marker, 'utf8')).toBe('forwarded-marker-2');
      expect(f.requests).toHaveLength(beforeParent + 1);
      expect(f.childLocalRequests).toBe(0);
      expect(f.modelRequests).toBe(8);
    } finally { await f.cleanup(); }
  }, 90_000);

  it('closes both ACP clients while the forwarded answer is pending', async () => {
    const f = new ForwardingFixture();
    try {
      await f.setup();
      const prompt = f.child!.client.prompt(f.childSession, 'Run the fixture write.').then((result) => ({ result }), (error: unknown) => ({ error }));
      await f.forwardedRequest();
      expect(f.inbox.pendingPermissionCount).toBe(1);
      await deadline(f.child!.client.close(), 'close waiting child', 12_000);
      expect(await deadline(prompt, 'closed child prompt')).toHaveProperty('error');
      expect(f.inbox.pendingPermissionCount).toBe(1);
      await deadline(f.parent!.client.close(), 'close waiting parent', 12_000);
      expect(f.pipeline.denyPendingForWorker(f.inbox, 'parent')).toHaveLength(1);
      expect(f.inbox.pendingPermissionCount).toBe(0);
      expect(f.childLocalRequests).toBe(0);
      expect(await readIfPresent(f.marker)).toBeUndefined();
    } finally { await f.cleanup(); }
  }, 60_000);
});
