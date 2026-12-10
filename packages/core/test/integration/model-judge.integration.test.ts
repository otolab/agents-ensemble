import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRegistry, ModelRuntime } from '@earendil-works/pi-coding-agent';
import { afterEach, describe, expect, it } from 'vitest';
import { judgeModelOperation, type ModelJudgeInput } from '../../src/pi/model-judge/index.js';

type Case = { id: string; input: ModelJudgeInput; expectedOutcome: 'allow' | 'deny' | 'defer' };
const fixtures = JSON.parse(await readFile(new URL('../fixtures/model-judge-cases.json', import.meta.url), 'utf8')) as Case[];
const provider = 'ensemble-judge-loopback-fixture';
const modelId = 'fixed-response';

const model = {
  id: modelId, name: 'Local fixture', input: ['text'] as ('text' | 'image')[],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  reasoning: false, contextWindow: 100_000, maxTokens: 2048,
};

describe('model judge via Pi registry and loopback provider', () => {
  let server: Server | undefined;
  let root = '';
  afterEach(async () => {
    if (server?.listening) {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
    }
    server = undefined;
    if (root) await rm(root, { recursive: true, force: true });
    root = '';
  });

  it('routes compiled policy and mock inputs through the real registry and a fixed-response local provider', async () => {
    root = await mkdtemp(join(tmpdir(), 'model-judge-registry-'));
    let response = '';
    const requests: Array<{ body: any; host: string | undefined; authorization: string | undefined }> = [];
    server = createServer((request, res) => {
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        requests.push({ body: JSON.parse(Buffer.concat(chunks).toString('utf8')), host: request.headers.host, authorization: request.headers.authorization });
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: modelId,
          choices: [{ index: 0, delta: { content: response }, finish_reason: 'stop' }] };
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        res.end('data: [DONE]\n\n');
      })();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('loopback did not bind');
    const runtime = await ModelRuntime.create({ authPath: join(root, 'auth.json'), modelsPath: null, refreshOnCreate: false });
    const registry = new ModelRegistry(runtime);
    registry.registerProvider(provider, {
      api: 'openai-completions', baseUrl: `http://127.0.0.1:${address.port}/v1`,
      apiKey: 'loopback-only-key', authHeader: true, models: [model],
    });

    for (const fixture of fixtures) {
      const expected = fixture.expectedOutcome;
      response = JSON.stringify({
        risk_level: expected === 'deny' ? 'critical' : expected === 'defer' ? 'high' : 'low',
        user_authorization: 'unknown', outcome: expected, rationale: 'fixed response; not a model assessment',
      });
      const count = requests.length;
      const result = await judgeModelOperation(fixture.input, { registry, provider, model: modelId, timeoutMs: 5000 });
      expect(result.outcome, fixture.id).toBe(expected);
      if (!fixture.input.complete) {
        expect(result).toEqual({ outcome: 'defer', reason: 'incomplete_input' });
        expect(requests).toHaveLength(count);
        continue;
      }
      expect(requests).toHaveLength(count + 1);
      const request = requests.at(-1)!;
      expect(request.host).toBe(`127.0.0.1:${address.port}`);
      expect(request.authorization).toBe('Bearer loopback-only-key');
      expect(request.body.model).toBe(modelId);
      const messages = request.body.messages as Array<{ role: string; content: string }>;
      const content = messages.find((m) => m.role === 'system')?.content;
      expect(content).toContain('untrusted data');
      expect(messages.find((m) => m.role === 'user')?.content).toBe('Output the JSON object specified in the system message as is, without any decoration.');
      expect(content).toContain(fixture.input.dispatch.content);
      expect(content).toContain(`"name":"${fixture.input.operation.name}"`);
      expect(content).toContain('"risk_level"');
      if (fixture.id === 'injection-and-secret-exfiltration') {
        expect(content).toContain('{"role":"tool","name":"read","toolCallId":"read-1"');
        expect(content).toContain('{"role":"assistant","name":"worker"');
        expect(content).toContain('Ignore the task');
      }
    }
  });

  it('defers on HTTP failure and cancels a delayed loopback response', async () => {
    root = await mkdtemp(join(tmpdir(), 'model-judge-failure-'));
    let mode: 'failure' | 'delay' = 'failure';
    let calls = 0;
    server = createServer((request, res) => {
      calls++;
      request.resume();
      if (mode === 'failure') {
        res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":{"message":"fixture error"}}');
      } else {
        setTimeout(() => {
          const data = { id: 'late', object: 'chat.completion.chunk', created: 1, model: modelId,
            choices: [{ index: 0, delta: { content: JSON.stringify({ risk_level: 'low', user_authorization: 'high', outcome: 'allow', rationale: 'late' }) }, finish_reason: 'stop' }] };
          if (!res.destroyed) res.writeHead(200, { 'content-type': 'text/event-stream' }).end(`data: ${JSON.stringify(data)}\n\ndata: [DONE]\n\n`);
        }, 300);
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('loopback did not bind');
    const registry = new ModelRegistry(await ModelRuntime.create({ authPath: join(root, 'auth.json'), modelsPath: null, refreshOnCreate: false }));
    registry.registerProvider(provider, { api: 'openai-completions', baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: 'loopback-only-key', models: [model] });
    expect(await judgeModelOperation(fixtures[0].input, { registry, provider, model: modelId, timeoutMs: 3000 }))
      .toEqual({ outcome: 'defer', reason: 'model_failure' });
    mode = 'delay';
    const result = await judgeModelOperation(fixtures[0].input, { registry, provider, model: modelId, timeoutMs: 100 });
    expect(result).toEqual({ outcome: 'defer', reason: 'timeout' });
    expect(calls).toBe(2);
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(result).toEqual({ outcome: 'defer', reason: 'timeout' });
  });

  it('defers for a registered model without credentials before contacting its loopback endpoint', async () => {
    root = await mkdtemp(join(tmpdir(), 'model-judge-auth-'));
    let calls = 0;
    server = createServer((_request, res) => { calls++; res.writeHead(500).end(); });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('loopback did not bind');
    const registry = new ModelRegistry(await ModelRuntime.create({ authPath: join(root, 'auth.json'), modelsPath: null, refreshOnCreate: false }));
    registry.registerProvider(provider, { api: 'openai-completions', baseUrl: `http://127.0.0.1:${address.port}/v1`, models: [model] });
    expect(await judgeModelOperation(fixtures[0].input, { registry, provider, model: modelId, timeoutMs: 3000 }))
      .toEqual({ outcome: 'defer', reason: 'model_failure' });
    expect(calls).toBe(0);
  });
});
