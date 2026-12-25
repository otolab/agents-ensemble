import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { AcpBridge } from '../../src/acp/acp-bridge.js';
import { JsonRpcResponseError } from '../../src/acp/json-rpc-peer.js';
import { resolveBuiltinPiAcpEntrypointPath } from '../../src/acp/pi-runtime.js';
import { formatSessionEventForConductor } from '../../src/conductor/session/format-session-event.js';
import { ConductorInbox } from '../../src/runtime/conductor-inbox.js';
import type { InboxMessage } from '../../src/runtime/types.js';
import { WorkerRuntime } from '../../src/runtime/worker-runtime.js';

const reason = "litellm.UnsupportedParamsError: vertex_ai does not support parameters: ['prompt_cache_key']";
const marker = { piAcp: { kind: 'prompt_failure' } };
type Failure = Extract<InboxMessage, { type: 'worker.failed' }>;

// The executable fixture uses a POSIX shebang, like the existing pi-acp CLI integration.
describe.skipIf(process.platform === 'win32')('installed builtin pi-acp prompt outcomes', () => {
  it('reports real ACP failures and preserves cancel, retry and preempt boundaries', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ensemble-pi-prompt-failure-'));
    const fakePi = join(root, 'fake-pi.cjs');
    const source = await readFile(fileURLToPath(new URL('../fixtures/pi-acp-prompt-fake.cjs', import.meta.url)));
    await writeFile(fakePi, source, { mode: 0o755 });
    const entrypoint = resolveBuiltinPiAcpEntrypointPath();
    let bridge: AcpBridge | undefined;
    let runtime: WorkerRuntime | undefined;
    try {
      bridge = await AcpBridge.connect({
        command: process.execPath,
        args: [entrypoint],
        cwd: root,
        authenticate: { kind: 'skip' },
        env: {
          PATH: process.env.PATH,
          HOME: root,
          USERPROFILE: root,
          XDG_CONFIG_HOME: root,
          XDG_CACHE_HOME: root,
          PI_CODING_AGENT_DIR: join(root, 'agent'),
          PI_CODING_AGENT_SESSION_DIR: join(root, 'sessions'),
          PI_ACP_PI_COMMAND: fakePi,
          FAKE_PI_ROOT: root,
          NODE_DISABLE_COMPILE_CACHE: '1',
        },
      });
      const errors: unknown[] = [];
      const originalPrompt = bridge.promptSession.bind(bridge);
      vi.spyOn(bridge, 'promptSession').mockImplementation(async (...args) => {
        try { return await originalPrompt(...args); }
        catch (error) { errors.push(error); throw error; }
      });
      const inbox = new ConductorInbox();
      const messages: InboxMessage[] = [];
      inbox.subscribe(message => { messages.push(message); });
      runtime = new WorkerRuntime({ inbox, connectAcp: async () => bridge!, ownsWorkerAcpConnections: false });
      const issue = { owner: 'org', repo: 'repo', number: 1, url: 'https://github.com/org/repo/issues/1' };
      runtime.start({ name: 'worker', kind: 'test', issueUrl: issue.url,
        worktree: { path: root, branch: 'test', issue },
        acpFingerprint: { preset: 'pi', piRuntime: 'builtin', command: 'pi-acp', args: [] },
        sessionState: { workers: [{ name: 'worker', kind: 'test' }], kinds: ['test'] } });
      await runtime.waitForIdle();
      await inbox.drain();
      messages.length = 0;

      const failures = () => messages.filter((message): message is Failure => message.type === 'worker.failed');
      const completed = () => messages.filter(message => message.type === 'worker.completed');
      const assertFailure = (index: number, diagnostic: string) => {
        const error = errors[index];
        expect(error).toBeInstanceOf(JsonRpcResponseError);
        expect(error).toMatchObject({ code: -32603, data: marker });
        expect((error as Error).message).toContain(diagnostic);
        const failure = failures()[index]!;
        expect(failure).toMatchObject({ scope: 'round', failureStage: 'round', error: (error as Error).message });
        const event = { type: 'worker.failed' as const, failure };
        const rendered = formatSessionEventForConductor(event);
        expect(rendered).toContain('worker.round.failed');
        const yaml = rendered.match(/```yaml\n([\s\S]*?)\n```/u)?.[1];
        expect(yaml).toBeDefined();
        expect((parseYaml(yaml!) as { error: string }).error).toBe(failure.error);
      };
      const send = (message: string) => expect(runtime!.sendWorkerMessage('worker', message).status).toBe('sent');

      send('model-failure');
      await vi.waitFor(() => expect(failures()).toHaveLength(1));
      await runtime.waitForIdle();
      assertFailure(0, reason);
      expect(JSON.stringify(messages)).not.toMatch(/RAW_(?:METADATA|BODY|TRAILING)_SENTINEL/);

      send('rpc-failure');
      await vi.waitFor(() => expect(failures()).toHaveLength(2));
      await runtime.waitForIdle();
      assertFailure(1, 'fixture RPC rejected input');

      send('next-round');
      await vi.waitFor(() => expect(completed()).toHaveLength(1));
      await runtime.waitForIdle();
      expect(completed()[0]?.result.prompt).toBe('next-round');
      send('retry');
      await vi.waitFor(() => expect(completed()).toHaveLength(2));
      await runtime.waitForIdle();
      expect(failures()).toHaveLength(2);
      expect(completed()[1]?.result.prompt).toBe('retry');

      send('cancel');
      await vi.waitFor(async () => expect(await readFile(join(root, 'requests.jsonl'), 'utf8')).toContain('"message":"cancel"'));
      expect(runtime.sendWorkerMessage('worker', 'after-cancel', { preempt: true }).status).toBe('preempted');
      await vi.waitFor(() => expect(completed()).toHaveLength(3));
      await runtime.waitForIdle();
      expect(failures()).toHaveLength(2);
      expect(completed()[2]?.result.prompt).toBe('after-cancel');

      await rm(join(root, 'aborted'), { force: true });
      send('race-failure');
      await vi.waitFor(() => expect(existsSync(join(root, 'stats-ready'))).toBe(true));
      expect(runtime.sendWorkerMessage('worker', 'after-race', { preempt: true }).status).toBe('preempted');
      await vi.waitFor(() => expect(existsSync(join(root, 'aborted'))).toBe(true));
      await writeFile(join(root, 'release-stats'), 'release');
      await vi.waitFor(() => expect(failures()).toHaveLength(3));
      await vi.waitFor(() => expect(completed()).toHaveLength(4));
      await runtime.waitForIdle();
      assertFailure(2, reason);
      expect(completed()[3]?.result.prompt).toBe('after-race');
      expect(runtime.getWorkerStatus('worker')?.state).toBe('idle');
    } finally {
      await runtime?.shutdown();
      await bridge?.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 25_000);
});
