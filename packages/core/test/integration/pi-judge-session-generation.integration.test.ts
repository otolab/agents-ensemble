import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureBuiltinPiConfig } from '../../src/acp/pi-builtin-config.js';
import { resolveBundledPiCliPath, resolveBundledPiJudgeExtensionPath, resolveBundledPiPermissionExtensionPath, resolveBundledPiSandboxExtensionPath } from '../../src/acp/pi-runtime.js';

describe('model judge across Pi RPC session generations', () => {
  let root = '';
  let child: ChildProcessWithoutNullStreams | undefined;
  let server: Server | undefined;
  afterEach(asyncCleanup);

  async function asyncCleanup() {
    if (child) {
      const process = child; child = undefined;
      if (process.exitCode === null && process.signalCode === null) {
        const closed = new Promise<void>((resolve) => process.once('close', () => resolve()));
        process.stdin.end();
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([closed, new Promise<void>((resolve) => { timer = setTimeout(() => { process.kill('SIGKILL'); resolve(); }, 3000); })]);
        if (timer) clearTimeout(timer);
      }
    }
    if (server) {
      const current = server; server = undefined;
      current.closeAllConnections();
      await new Promise<void>((resolve) => current.close(() => resolve()));
    }
    if (root) await rm(root, { recursive: true, force: true });
    root = '';
  }

  it('cancels an in-flight judge across sessions and judges reused and fresh IDs without mixing contexts', async () => {
    root = await mkdtemp(join(tmpdir(), 'pi-judge-generation-'));
    const cwd = join(root, 'work');
    const agentDir = join(root, 'agent');
    const log = join(root, 'observer.jsonl');
    const observer = join(root, 'observer.mjs');
    const oldMarker = join(cwd, 'old.txt');
    const reusedMarker = join(cwd, 'reused.txt');
    const freshMarker = join(cwd, 'fresh.txt');
    await Promise.all([mkdir(cwd), mkdir(agentDir)]);
    ensureBuiltinPiConfig({ agentDir });
    await mkdir(join(agentDir, 'extensions/ensemble-model-judge'), { recursive: true });
    await writeFile(join(agentDir, 'extensions/ensemble-model-judge/config.json'), JSON.stringify({ provider: 'probe', model: 'judge', timeoutMs: 15000 }));
    await writeFile(observer, `import { appendFileSync } from 'node:fs';
const log = (value) => appendFileSync(${JSON.stringify(log)}, JSON.stringify(value) + '\\n');
export default function(pi) {
 pi.on('tool_call', (event, ctx) => {
  const sessionId = ctx.sessionManager.getSessionId();
  const signal = ctx.signal;
  log({ event:'tool', id:event.toolCallId, sessionId, hasSignal:!!signal, aborted:signal?.aborted });
  if (event.toolCallId === 'reused-id' && signal) {
   signal.addEventListener('abort', () => log({ event:'abort', id:event.toolCallId, sessionId }), { once:true });
  }
 });
 pi.on('session_shutdown', (_event, ctx) => log({ event:'shutdown', sessionId:ctx.sessionManager.getSessionId() }));
}`);
    const requests: Array<Record<string, unknown>> = [];
    let heldJudge: ServerResponse | undefined;
    server = createServer((request, response) => {
      void (async () => {
        let body = ''; for await (const chunk of request) body += String(chunk);
        const parsed = JSON.parse(body) as Record<string, unknown>;
        requests.push(parsed);
        const isJudge = parsed.model === 'judge';
        const isUpdate = isJudge && (parsed.messages as Array<{ role?: string; content?: string }>).some((item) => item.role === 'system' && item.content?.startsWith('Update a memory'));
        const judgeCount = requests.filter((item) => item.model === 'judge' && (item.messages as Array<{ role?: string; content?: string }>).some((message) => message.role === 'system' && message.content?.includes('### Proposed operation'))).length;
        if (isJudge && !isUpdate && judgeCount === 1) { heldJudge = response; return; }
        const messages = parsed.messages as Array<{ role?: string; content?: unknown }>;
        let lastUser = messages.length - 1;
        while (lastUser >= 0 && messages[lastUser]?.role !== 'user') lastUser--;
        const dispatch = JSON.stringify(messages[lastUser]?.content);
        const hasToolResult = messages.slice(lastUser + 1).some((message) => message.role === 'tool');
        const operation = dispatch.includes('old dispatch') ? { id: 'reused-id', path: oldMarker }
          : dispatch.includes('reused dispatch') ? { id: 'reused-id', path: reusedMarker }
            : dispatch.includes('fresh dispatch') ? { id: 'fresh-id', path: freshMarker } : undefined;
        const call = !isJudge && !hasToolResult && operation;
        const delta = isJudge
          ? { content: JSON.stringify(isUpdate ? { permissions: '' } : { risk_level: 'low', user_authorization: 'unknown', rationale: 'Fixture reason.', outcome: 'allow' }) }
          : call ? { tool_calls: [{ index: 0, id: operation.id, type: 'function', function: { name: 'write', arguments: JSON.stringify({ path: operation.path, content: 'fixture' }) } }] }
            : { content: 'fixture complete' };
        const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: parsed.model, choices: [{ index: 0, delta, finish_reason: call ? null : 'stop' }] };
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write(`data: ${JSON.stringify(chunk)}\n\n`);
        if (call) response.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
        response.end('data: [DONE]\n\n');
      })().catch(() => response.writeHead(500).end());
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('loopback bind failed');
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { probe: { api: 'openai-completions', baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: 'fixture-not-a-credential', models: ['worker', 'judge'].map((id) => ({ id, name: id, contextWindow: 16000, maxTokens: 1000, reasoning: false })) } } }));
    child = spawn(process.execPath, [resolveBundledPiCliPath(), '-e', resolveBundledPiSandboxExtensionPath(), '-e', resolveBundledPiJudgeExtensionPath(), '-e', observer, '-e', resolveBundledPiPermissionExtensionPath(), '--mode', 'rpc', '--no-session', '--provider', 'probe', '--model', 'worker'], {
      cwd, env: { ...process.env, HOME: root, USERPROFILE: root, PI_CODING_AGENT_DIR: agentDir, NODE_DISABLE_COMPILE_CACHE: '1', PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    const messages: Array<Record<string, unknown>> = [];
    const dialogs: Array<Record<string, unknown>> = [];
    let pending = ''; let stderr = '';
    child.stdout.on('data', (data: Buffer) => {
      pending += data.toString();
      const lines = pending.split('\n'); pending = lines.pop() ?? '';
      for (const line of lines) {
        let message: Record<string, unknown>;
        try { message = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
        messages.push(message);
        if (message.type === 'extension_ui_request' && message.method === 'select') {
          dialogs.push(message);
          const options = message.options as string[];
          child?.stdin.write(JSON.stringify({ type: 'extension_ui_response', id: message.id, ...(options.includes('No') ? { value: 'No' } : { cancelled: true }) }) + '\n');
        }
      }
    });
    child.stderr.on('data', (data: Buffer) => { stderr += data.toString(); });
    child.stdin.on('error', () => {});
    const send = (value: object) => child!.stdin.write(JSON.stringify(value) + '\n');
    const waitFor = async (predicate: () => boolean | Promise<boolean>, label: string) => {
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        if (await predicate()) return;
        if (child?.exitCode !== null) throw new Error(`Pi exited during ${label}: ${stderr}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`timed out waiting for ${label}: ${stderr}`);
    };
    const rows = async (): Promise<Array<Record<string, unknown>>> => {
      try { return (await readFile(log, 'utf8')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    };
    const response = (id: string) => messages.find((message) => message.type === 'response' && message.id === id);
    send({ id: 'state-old', type: 'get_state' });
    await waitFor(() => !!response('state-old'), 'old session state');
    const oldSession = (response('state-old')!.data as { sessionId: string }).sessionId;
    expect(oldSession).toBeTruthy();

    send({ id: 'old', type: 'prompt', message: 'old dispatch' });
    await waitFor(() => !!heldJudge, 'old judge request');
    await waitFor(async () => (await rows()).some((row) => row.event === 'tool' && row.id === 'reused-id' && row.sessionId === oldSession && row.hasSignal === true && row.aborted === false), 'old tool signal');
    send({ id: 'state-live', type: 'get_state' });
    await waitFor(() => !!response('state-live'), 'in-flight old session state');
    expect(response('state-live')).toMatchObject({ success: true, data: { sessionId: oldSession, isStreaming: true } });
    expect(heldJudge?.destroyed).toBe(false);
    send({ id: 'new-session', type: 'new_session' });
    await waitFor(async () => (await rows()).some((row) => row.event === 'abort' && row.id === 'reused-id' && row.sessionId === oldSession), 'old tool cancellation');
    expect(response('new-session')).toBeUndefined();
    expect(heldJudge?.destroyed).toBe(false);
    expect(existsSync(oldMarker)).toBe(false);
    const held = heldJudge!;
    const finished = once(held, 'finish');
    const verdict = { risk_level: 'low', user_authorization: 'unknown', rationale: 'Fixture reason.', outcome: 'allow' };
    const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'judge', choices: [{ index: 0, delta: { content: JSON.stringify(verdict) }, finish_reason: 'stop' }] };
    held.writeHead(200, { 'content-type': 'text/event-stream' });
    held.write(`data: ${JSON.stringify(chunk)}\n\n`);
    held.end('data: [DONE]\n\n');
    await finished;
    await waitFor(() => !!response('new-session'), 'new session');
    expect(response('new-session')).toMatchObject({ success: true, data: { cancelled: false } });
    expect((await rows()).some((row) => row.event === 'shutdown' && row.sessionId === oldSession)).toBe(true);
    expect(existsSync(oldMarker)).toBe(false);
    send({ id: 'state-new', type: 'get_state' });
    await waitFor(() => !!response('state-new'), 'new session state');
    const newSession = (response('state-new')!.data as { sessionId: string }).sessionId;
    expect(newSession).toBeTruthy(); expect(newSession).not.toBe(oldSession);

    expect(dialogs).toHaveLength(0);
    let settled = messages.filter((message) => message.type === 'agent_settled').length;
    send({ id: 'reused', type: 'prompt', message: 'reused dispatch' });
    await waitFor(() => messages.filter((message) => message.type === 'agent_settled').length > settled, 'reused ID settled');
    expect(dialogs).toHaveLength(0);
    expect(requests.filter((item) => item.model === 'judge' && (item.messages as Array<{ role?: string; content?: string }>).some((message) => message.role === 'system' && message.content?.includes('### Proposed operation')))).toHaveLength(2);
    expect(await readFile(reusedMarker, 'utf8')).toBe('fixture');
    expect((await rows()).filter((row) => row.event === 'tool' && row.id === 'reused-id')).toEqual([
      expect.objectContaining({ sessionId: oldSession, hasSignal: true }),
      expect.objectContaining({ sessionId: newSession, hasSignal: true }),
    ]);

    settled = messages.filter((message) => message.type === 'agent_settled').length;
    send({ id: 'fresh', type: 'prompt', message: 'fresh dispatch' });
    await waitFor(() => messages.filter((message) => message.type === 'agent_settled').length > settled, 'fresh ID settled');
    expect(dialogs).toHaveLength(0);
    const judges = requests.filter((item) => item.model === 'judge' && (item.messages as Array<{ role?: string; content?: string }>).some((message) => message.role === 'system' && message.content?.includes('### Proposed operation')));
    expect(judges).toHaveLength(3);
    const judgeUser = (request: Record<string, unknown>) =>
      (request.messages as Array<{ role: string; content: string }>).find((message) => message.role === 'system')!.content;
    const operation = (content: string) => {
      const match = /^### Proposed operation\n\n```json\n(.+)\n```$/mu.exec(content);
      expect(match).not.toBeNull();
      return JSON.parse(match![1]!);
    };
    const oldUser = judgeUser(judges[0]!);
    const reusedUser = judgeUser(judges[1]!);
    const freshUser = judgeUser(judges[2]!);
    const initial = 'The worker has just started and has not yet received a work instruction from the conductor.';
    expect(oldUser).toContain(initial);
    expect(oldUser).not.toContain('old dispatch');
    expect(operation(oldUser)).toEqual({ name: 'write', input: { path: oldMarker, content: 'fixture' } });
    expect(reusedUser).toContain(initial);
    expect(reusedUser).not.toContain('old dispatch');
    expect(operation(reusedUser)).toEqual({ name: 'write', input: { path: reusedMarker, content: 'fixture' } });
    expect(freshUser).toContain('fresh dispatch');
    expect(operation(freshUser)).toEqual({ name: 'write', input: { path: freshMarker, content: 'fixture' } });
    expect(freshUser).not.toContain('old dispatch');
    expect(freshUser).not.toContain('reused dispatch');
    expect(await readFile(freshMarker, 'utf8')).toBe('fixture');
    expect(await readFile(reusedMarker, 'utf8')).toBe('fixture');
    expect(existsSync(oldMarker)).toBe(false);
  }, 60000);
});
