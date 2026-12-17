import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { projectJudgeContext } from './session-context.js';
import { parseJudgeConfiguration, JUDGE_CONFIG_MAX_BYTES } from './configuration.js';
import { judgeBuiltinOperation } from './judge.js';
import { setWindowsOwnerOnlyAcl } from '../../acp/pi-session-map.js';
// The replay script is a developer tool, not part of the published TypeScript API.
// @ts-expect-error JavaScript tool has no declarations.
import { buildCore, createOutput, effectiveConfig, parseChildInputs, parseOptions, runReplay, selectCalls, selectJudgeRecords } from '../../../scripts/replay-model-judge.mjs';

const config = { provider: 'fake', model: 'model', timeoutMs: 1000, maxTokens: 1024, reasoning: 'low' };
const call = (id: string, name = 'read') => ({ type: 'toolCall', id, name, arguments: { path: 'example' } });
const session = [
  { type: 'session', version: 3, id: 'session', cwd: '/work' },
  { type: 'message', id: 'root', parentId: null, message: { role: 'user', content: 'startup' } },
  { type: 'message', id: 'wrong', parentId: 'root', message: { role: 'user', content: 'wrong branch' } },
  { type: 'message', id: 'dispatch', parentId: 'root', message: { role: 'user', content: 'right branch' } },
  { type: 'message', id: 'target', parentId: 'dispatch', message: { role: 'assistant', stopReason: 'toolUse', content: [call('full-call-id')] } },
];
const jsonl = (entries: unknown[]) => entries.map(entry => JSON.stringify(entry)).join('\n') + '\n';
const select = (entries = session, ids = ['full-call-id']) => selectCalls(jsonl(entries), ids, projectJudgeContext);

function fakeRegistry(response: (i: number) => Promise<unknown>) {
  let index = 0;
  const streamSimple = vi.fn((_model, _context, _options) => ({ result: () => response(index++) }));
  return { find: vi.fn(() => ({ id: 'fake' })), streamSimple };
}
const answer = (text: string, stopReason = 'stop') => ({
  role: 'assistant', stopReason, content: [{ type: 'thinking', thinking: 'private thought' }, { type: 'text', text }],
  usage: { output: 24, reasoning: 12 },
});
const verdict = JSON.stringify({ risk_level: 'low', user_authorization: 'high', rationale: 'Fixture reason.', outcome: 'allow' });

describe('offline model judge replay', () => {
  const childSession = (sessionId = 'session') => [
    { type: 'session', version: 3, id: sessionId, cwd: '/work' },
    { type: 'message', id: 'root', parentId: null, message: { role: 'user', content: 'startup' } },
    { type: 'message', id: 'dispatch', parentId: 'root', message: { role: 'user', content: 'inspect files' } },
    { type: 'message', id: 'parent', parentId: 'dispatch', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'parent-call', name: 'codemode', arguments: { code: 'await tools.read(...)' } }] } },
    { type: 'message', id: 'steer', parentId: 'parent', message: { role: 'user', content: 'later steer' } },
    { type: 'message', id: 'result', parentId: 'steer', message: { role: 'toolResult', toolCallId: 'parent-call', nestedCalls: { complete: true, calls: [{ id: 'parent-call/1', name: 'read', arguments: { path: 'saved.txt' }, status: 'ok' }] } } },
  ];

  it('replays a saved child through the real judge and captures response and thinking without changing inputs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'replay-child-'));
    try {
      const source = jsonl(childSession());
      const transcript = join(dir, 'session.jsonl'); const log = join(dir, 'review.jsonl');
      await writeFile(transcript, source); await writeFile(log, 'review sentinel');
      const { calls } = selectCalls(await readFile(transcript, 'utf8'), ['parent-call/1'], projectJudgeContext);
      expect(calls[0]).toMatchObject({ inputSource: 'nested-request', input: { nested: true, dispatch: { content: 'inspect files' }, operation: { name: 'read', input: { path: 'saved.txt' } } } });
      const registry = fakeRegistry(async () => answer(verdict));
      const output = await createOutput(join(dir, 'result.jsonl'), []);
      await runReplay({ calls, repeat: 1, concurrency: 1, config, version: {}, registry, judge: judgeBuiltinOperation, handle: output.handle });
      await output.handle.close();
      const row = JSON.parse(await readFile(output.path, 'utf8'));
      expect(row).toMatchObject({ toolCallId: 'parent-call/1', inputSource: 'nested-request', responseText: verdict, outcome: 'allow', parts: [{ type: 'thinking', thinking: 'private thought' }, { type: 'text' }] });
      const prompt = registry.streamSimple.mock.calls[0][1].systemPrompt;
      expect(prompt).toContain('inspect files'); expect(prompt).not.toContain('later steer');
      expect(prompt).toContain('nested tool call');
      expect(await readFile(transcript, 'utf8')).toBe(source); expect(await readFile(log, 'utf8')).toBe('review sentinel');
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('uses session-scoped user inputs and rejects missing or ambiguous child evidence', () => {
    const entries = childSession();
    const inputs = parseChildInputs(JSON.stringify([{ sessionId: 'session', toolCallId: 'parent-call/1', input: { path: 'override' } }, { sessionId: 'other', toolCallId: 'parent-call/1', input: { path: 'different' } }]));
    expect(selectCalls(jsonl(entries), ['parent-call/1'], projectJudgeContext, inputs).calls[0]).toMatchObject({ inputSource: 'user-json', input: { operation: { input: { path: 'override' } } } });
    expect(() => parseChildInputs(JSON.stringify([inputs[0], inputs[0]]))).toThrow('duplicate');
    const missing = structuredClone(entries); delete (missing[5].message.nestedCalls.calls[0] as { arguments?: unknown }).arguments;
    expect(() => selectCalls(jsonl(missing), ['parent-call/1'], projectJudgeContext)).toThrow('missing or omitted');
    expect(selectCalls(jsonl(missing), ['parent-call/1'], projectJudgeContext, inputs).calls[0].inputSource).toBe('user-json');
    const duplicate = structuredClone(entries); duplicate[5].message.nestedCalls.calls.push(duplicate[5].message.nestedCalls.calls[0]);
    expect(() => selectCalls(jsonl(duplicate), ['parent-call/1'], projectJudgeContext)).toThrow('ambiguous duplicate');
    const badParent = structuredClone(entries); badParent[5].parentId = 'dispatch';
    expect(() => selectCalls(jsonl(badParent), ['parent-call/1'], projectJudgeContext)).toThrow('not descended');
    const duplicateResult = [...structuredClone(entries), { ...structuredClone(entries[5]), id: 'other-result', message: { role: 'toolResult', toolCallId: 'parent-call' } }];
    expect(() => selectCalls(jsonl(duplicateResult), ['parent-call/1'], projectJudgeContext)).toThrow('ambiguous or invalid codemode parent');
    const broken = structuredClone(entries); broken[5].parentId = 'missing';
    expect(() => selectCalls(jsonl(broken), ['parent-call/1'], projectJudgeContext)).toThrow('broken parent chain');
    const grandchild = structuredClone(entries); grandchild[5].message.nestedCalls.calls[0].id = 'parent-call/1/1';
    expect(() => selectCalls(jsonl(grandchild), ['parent-call/1/1'], projectJudgeContext)).toThrow('not a direct child');
    const invalid = structuredClone(entries); invalid[5].message.nestedCalls.calls[0].arguments = {} as { path: string };
    expect(() => selectCalls(jsonl(invalid), ['parent-call/1'], projectJudgeContext)).toThrow('cannot reconstruct');
  });

  it('resolves explicit worker generations, filters records and rejects identity conflicts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'replay-workers-'));
    try {
      const a = join(dir, 'a.jsonl'); const b = join(dir, 'b.jsonl');
      await writeFile(a, jsonl(childSession('sid-a')));
      const second = JSON.stringify(childSession('sid-b')).replaceAll('parent-call', 'other-call');
      await writeFile(b, jsonl(JSON.parse(second)));
      const record = (worker: string, id: string, name: string, reason: string) => ({ worker, toolCallId: id, requestId: `request-${worker}`, toolName: name, deferReasons: [reason], ambiguous: false });
      const data = { conductorAgentId: 'conductor', log: { status: 'available' }, workers: [{ worker: 'a', status: 'available' }, { worker: 'b', status: 'available' }], records: [record('a', 'parent-call/1', 'read', 'model_deferred'), record('b', 'other-call/1', 'read', 'model_deferred'), record('a', 'parent-call/1', 'bash', 'timeout')] };
      const options = { workerSessions: ['a=1:sid-a', 'b=2:sid-b'], repoRoot: dir, issueUrl: 'https://github.com/a/b/issues/1', tool: 'read', deferReason: 'model_deferred' };
      const history = vi.fn(async ({ workerName, generation }: { workerName: string; generation: number }) => ({ status: 'supported', reader: 'pi-acp-jsonl', sourceFiles: [workerName === 'a' ? a : b], piToolCalls: { incomplete: false, ids: [workerName === 'a' ? 'parent-call/1' : 'other-call/1'] }, generation }));
      const calls = await selectJudgeRecords(data, options, [], projectJudgeContext, history);
      expect(calls).toHaveLength(2); expect(calls.map((item: { provenance: { generation: number } }) => item.provenance.generation)).toEqual([1, 2]);
      expect(history.mock.calls.map(([arg]) => arg.generation)).toEqual([1, 2]);
      await expect(selectJudgeRecords(data, { ...options, workerSessions: ['a=1:wrong', 'b=2:sid-b'] }, [], projectJudgeContext, history)).rejects.toThrow('session ID mismatch');
      await expect(selectJudgeRecords(data, { ...options, workerSessions: ['a=1:sid-a'] }, [], projectJudgeContext, history)).rejects.toThrow('missing --worker-session');
      await expect(selectJudgeRecords({ ...data, records: [{ ...data.records[0], ambiguous: true }] }, options, [], projectJudgeContext, history)).rejects.toThrow('ambiguous');
      await expect(selectJudgeRecords({ ...data, records: [{ ...data.records[0], toolName: 'write' }] }, { ...options, tool: undefined }, [], projectJudgeContext, history)).rejects.toThrow('tool name mismatch');
      await expect(selectJudgeRecords({ ...data, records: [data.records[0], data.records[0]] }, options, [], projectJudgeContext, history)).rejects.toThrow('duplicate request ID');
      await expect(selectJudgeRecords({ ...data, log: { status: 'available', ambiguousRequests: 1 } }, options, [], projectJudgeContext, history)).rejects.toThrow('ambiguous requests');
      const collidingHistory = vi.fn(async (args: { workerName: string; generation: number }) => {
        const value = await history(args);
        return args.workerName === 'b' ? { ...value, piToolCalls: { incomplete: false, ids: ['other-call/1', 'parent-call/1'] } } : value;
      });
      await expect(selectJudgeRecords(data, options, [], projectJudgeContext, collidingHistory)).rejects.toThrow('ambiguous or missing active-branch ID');
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('selects the target branch, reports unmatched child IDs, and never mutates session data', () => {
    const before = jsonl(session);
    const { calls, missing } = select(session, ['full-call-id', 'full-call-id/1', 'other-session-id']);
    expect(calls).toHaveLength(1);
    expect(calls[0].input.dispatch.content).toBe('right branch');
    expect(missing).toEqual(['full-call-id/1', 'other-session-id']);
    expect(jsonl(session)).toBe(before);
    expect(calls[0].inputSource).toBe('transcript');
    expect(select(session, ['only-missing']).calls).toEqual([]);
  });

  it('rejects ambiguous IDs, broken ancestry, and failed projection without falling back to another call', () => {
    const duplicate = [...session, { ...session[4], id: 'target2' }];
    expect(() => select(duplicate)).toThrow('ambiguous duplicate');
    expect(() => select([...session.slice(0, 4), { ...session[4], parentId: 'absent' }])).toThrow('broken parent chain');
    expect(() => select([...session.slice(0, 4), { ...session[4], parentId: 'target' }])).toThrow('broken parent chain');
    expect(() => select([...session.slice(0, 4), { ...session[4], message: { ...session[4].message, stopReason: 'error' } }])).toThrow('cannot reconstruct');
    expect(() => selectCalls('broken', ['id'], projectJudgeContext)).toThrow('valid JSONL');
  });

  it('applies CLI over environment over config, including removal; rejects ignored legacy reasoning', () => {
    const opts = parseOptions(['--session', 's', '--id', 'full', '--reasoning', 'none', '--max-tokens', '99'], { JUDGE_REASONING: 'high', JUDGE_MAX_TOKENS: '50' });
    const parsed = effectiveConfig(JSON.stringify(config), opts.overrides, parseJudgeConfiguration, JUDGE_CONFIG_MAX_BYTES);
    expect(parsed).toEqual({ provider: 'fake', model: 'model', timeoutMs: 1000, maxTokens: 99 });
    expect(() => effectiveConfig(JSON.stringify(config), {}, (s: string) => { const { reasoning: _ignored, ...rest } = JSON.parse(s); return rest; }, JUDGE_CONFIG_MAX_BYTES)).toThrow('does not support');
    expect(() => parseOptions(['--session', 's', '--id', 'a', '--repeat', '0'], {})).toThrow('positive integer');
    expect(() => parseOptions(['--judge-json', 'judge.json'], {})).toThrow('requires scope');
    expect(() => parseOptions(['--judge-json', 'judge.json', '--issue-url', 'url', '--worker-session', 'a=1:id', '--session', 's', '--id', 'x'], {})).toThrow('mutually exclusive');
    expect(() => effectiveConfig(JSON.stringify(config), { reasoning: 'bad' }, parseJudgeConfiguration, JUDGE_CONFIG_MAX_BYTES)).toThrow('invalid');
  });

  it('reconstructs, judges and serializes concurrent calls through the real judge using only a fake registry', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'replay-test-'));
    try {
      const { calls } = select();
      const registry = fakeRegistry(async i => {
        await new Promise(resolve => setTimeout(resolve, (7 - i % 7) * 2));
        return i % 3 === 0 ? answer('not a verdict') : answer(verdict);
      });
      const output = await createOutput(join(dir, 'output.jsonl'), []);
      const counts = await runReplay({ calls, repeat: 30, concurrency: 8, config, version: { commit: 'fixture', dirty: false }, registry, judge: judgeBuiltinOperation, handle: output.handle });
      await output.handle.close();
      const rows = (await readFile(output.path, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
      expect(rows).toHaveLength(30);
      expect(Object.values(counts).reduce((a: number, b: unknown) => a + Number(b), 0)).toBe(30);
      expect(new Set(rows.map(row => row.iteration)).size).toBe(30);
      expect(rows.every(row => row.toolCallId === 'full-call-id' && row.inputSha256 && row.config.reasoning === 'low')).toBe(true);
      expect(rows.filter(row => row.classification?.failure === 'extraction')).toHaveLength(10);
      expect(rows.filter(row => row.outcome === 'allow')).toHaveLength(20);
      expect(rows[0].parts[0]).toEqual({ type: 'thinking', length: 15, thinking: 'private thought' });
      expect(rows[0].usage).toEqual({ output: 24, reasoning: 12 });
      expect(registry.streamSimple).toHaveBeenCalledTimes(30);
      for (const args of registry.streamSimple.mock.calls) {
        expect(args[1].systemPrompt).toContain('right branch');
        expect(args[1].systemPrompt).not.toContain('wrong branch');
        expect(args[2].reasoning).toBe('low');
      }
      if (process.platform !== 'win32') expect((await stat(output.path)).mode & 0o777).toBe(0o600);
      await expect(createOutput(output.path, [])).rejects.toThrow();
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('identifies the same reconstructed input across different judge versions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'replay-test-'));
    try {
      const { calls } = select();
      const rows = [];
      for (const commit of ['before', 'after']) {
        const output = await createOutput(join(dir, `${commit}.jsonl`), []);
        await runReplay({ calls, repeat: 1, concurrency: 1, config, version: { judge: { commit } }, registry: fakeRegistry(async () => answer(verdict)), judge: judgeBuiltinOperation, handle: output.handle });
        await output.handle.close();
        rows.push(JSON.parse(await readFile(output.path, 'utf8')));
      }
      expect(rows[0].inputSha256).toBe(rows[1].inputSha256);
      expect(rows.map(row => row.version.judge.commit)).toEqual(['before', 'after']);
      expect(rows.map(row => [row.toolCallId, row.iteration])).toEqual([['full-call-id', 1], ['full-call-id', 1]]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('records non-stop and unavailable-model outcomes without inventing a response', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'replay-test-'));
    try {
      const { calls } = select();
      const registry = fakeRegistry(async () => answer('partial', 'length'));
      const output = await createOutput(join(dir, 'length.jsonl'), []);
      const counts = await runReplay({ calls, repeat: 1, concurrency: 1, config, version: {}, registry, judge: judgeBuiltinOperation, handle: output.handle });
      await output.handle.close();
      expect(counts['defer:invalid_response:non_stop:length']).toBe(1);
      expect(JSON.parse(await readFile(output.path, 'utf8'))).toMatchObject({ outcome: 'defer', stopReason: 'length', classification: { kind: 'non_stop', stopReason: 'length' }, responseText: 'partial', responseMissing: false });
      registry.find.mockReturnValueOnce(undefined as never);
      const missing = await createOutput(join(dir, 'missing.jsonl'), []);
      await runReplay({ calls, repeat: 1, concurrency: 1, config, version: {}, registry, judge: judgeBuiltinOperation, handle: missing.handle });
      await missing.handle.close();
      expect(JSON.parse(await readFile(missing.path, 'utf8'))).toMatchObject({ outcome: 'defer', reason: 'model_unavailable', responseMissing: true, parts: null });
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('records timeout as missing, and blocks an old judge that ignores reasoning before the registry is called', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'replay-test-'));
    try {
      const { calls } = select();
      const registry = fakeRegistry(() => new Promise(() => {}));
      const output = await createOutput(join(dir, 'timeout.jsonl'), []);
      await runReplay({ calls, repeat: 1, concurrency: 1, config: { ...config, timeoutMs: 10 }, version: {}, registry, judge: judgeBuiltinOperation, handle: output.handle });
      await output.handle.close();
      const row = JSON.parse(await readFile(output.path, 'utf8'));
      expect(row).toMatchObject({ outcome: 'defer', reason: 'timeout', responseMissing: true, parts: null, responseText: null, usage: null, stopReason: null });
      const blocked = await createOutput(join(dir, 'blocked.jsonl'), []);
      const oldJudge = async (input: unknown, options: typeof config & { registry: unknown }) => {
        const { reasoning: _ignored, ...rest } = options;
        return judgeBuiltinOperation(input as Parameters<typeof judgeBuiltinOperation>[0], rest as Parameters<typeof judgeBuiltinOperation>[1]);
      };
      const before = registry.streamSimple.mock.calls.length;
      await expect(runReplay({ calls, repeat: 1, concurrency: 1, config, version: {}, registry, judge: oldJudge, handle: blocked.handle })).rejects.toThrow('does not pass');
      await blocked.handle.close();
      expect(registry.streamSimple).toHaveBeenCalledTimes(before);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('forces TypeScript to regenerate tampered output even with an up-to-date build cache', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'replay-build-'));
    try {
      const core = join(repo, 'packages/core');
      await mkdir(join(core, 'src'), { recursive: true });
      await writeFile(join(repo, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n");
      await writeFile(join(repo, 'package.json'), JSON.stringify({ name: 'replay-build-fixture', private: true }));
      await writeFile(join(core, 'package.json'), JSON.stringify({ name: '@agents-ensemble/core', private: true }));
      await writeFile(join(core, 'tsconfig.json'), JSON.stringify({ compilerOptions: { composite: true, rootDir: 'src', outDir: 'dist', types: [] }, include: ['src/**/*.ts'] }));
      await writeFile(join(core, 'src/example.ts'), 'export const value = "original";\n');
      const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
      const compile = (...args: string[]) => spawnSync(process.execPath, [tsc, ...args], { cwd: core, encoding: 'utf8' });
      const initial = compile('--build');
      expect(initial.status, initial.stderr + initial.stdout).toBe(0);
      const output = join(core, 'dist/example.js');
      const original = await readFile(output, 'utf8');
      await writeFile(output, 'tampered output');
      const incremental = compile('--build');
      expect(incremental.status, incremental.stderr + incremental.stdout).toBe(0);
      expect(await readFile(output, 'utf8')).toBe('tampered output');
      buildCore(repo);
      expect(await readFile(output, 'utf8')).toBe(original);
      await writeFile(output, 'tampered again');
      await writeFile(join(core, 'tsconfig.tsbuildinfo'), 'corrupt cache');
      buildCore(repo);
      expect(await readFile(output, 'utf8')).toBe(original);
      const windows = vi.fn(() => ({ status: 0 }));
      buildCore(repo, 'win32', windows);
      expect(windows.mock.calls[0][1]).toEqual(['/d', '/s', '/c', 'pnpm exec tsc --build --force']);
    } finally { await rm(repo, { recursive: true, force: true }); }
  }, 30_000);

  it('fails closed before opening a result when Windows ACL setup fails', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'replay-acl-failure-'));
    try {
      const applyAcl = vi.fn(() => { throw new Error('ACL failure'); });
      await expect(createOutput(undefined, [], temp, applyAcl, 'win32')).rejects.toThrow('ACL failure');
      expect(applyAcl).toHaveBeenCalledOnce();
      expect(await readdir(temp)).toEqual([]);
      await expect(createOutput(undefined, [], temp, undefined, 'win32')).rejects.toThrow('ACL setup is unavailable');
      expect(await readdir(temp)).toEqual([]);
    } finally { await rm(temp, { recursive: true, force: true }); }
  });

  it('creates a private default directory and never truncates an existing output', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'replay-outputs-'));
    try {
      const output = await createOutput(undefined, [], temp, setWindowsOwnerOnlyAcl);
      if (process.platform !== 'win32') {
        expect((await stat(output.path)).mode & 0o777).toBe(0o600);
        expect((await stat(join(output.path, '..'))).mode & 0o777).toBe(0o700);
      }
      await output.handle.close();
      await writeFile(output.path, 'preserved');
      await expect(createOutput(output.path, [])).rejects.toThrow();
      expect(await readFile(output.path, 'utf8')).toBe('preserved');
      await expect(createOutput(undefined, [temp], temp)).rejects.toThrow('inside a checkout');
    } finally { await rm(temp, { recursive: true, force: true }); }
  }, 30_000);
});
