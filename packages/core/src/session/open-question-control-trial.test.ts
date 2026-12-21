import net from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  startOpenQuestionControlServer,
  type OpenQuestionControlServerOptions,
} from './index.js';

/**
 * #1344 の公開 UDS/callback 境界だけを観測する限定比較。
 * 入力は実行前の Issue コメントと Lean ContractChecks に並記する。
 * https://github.com/otolab/agents-ensemble/issues/1344#issuecomment-7906523380
 * 追加2例の実行前記録:
 * https://github.com/otolab/agents-ensemble/issues/1344#issuecomment-7906727791
 *
 * expectedObserved は現行挙動を確認する観測値で、設計の正解でも Lean の期待値でもない。
 * 特に delivery:null の next 扱いを追認せず、Lean の拒否との差を Issue に残す。
 * callback は代役であり、実 queue、配送、割込み、記録は通さない。
 * 応答受信から内部の決定時点・書込み時点を観測したとはしない。
 */
type CallbackInput = Parameters<
  NonNullable<OpenQuestionControlServerOptions['sendOperatorMessage']>
>[0];

type TrialCase = {
  caseId: string;
  id: number;
  params: Record<string, unknown>;
  callbackResult: boolean;
  expectedObserved: {
    calls: CallbackInput[];
    response: Record<string, unknown>;
  };
};

const cases: TrialCase[] = [
  {
    caseId: 'normal', id: 11, params: { text: 'hello' }, callbackResult: true,
    expectedObserved: {
      calls: [{ text: 'hello', delivery: 'next' }],
      response: { jsonrpc: '2.0', id: 11, result: { queued: true, delivery: 'next' } },
    },
  },
  {
    caseId: 'invalid-text', id: 12, params: { text: ' ' }, callbackResult: true,
    expectedObserved: {
      calls: [],
      response: {
        jsonrpc: '2.0', id: 12,
        error: { code: -32602 },
      },
    },
  },
  {
    caseId: 'callback-false', id: 13,
    params: { text: 'hello', delivery: 'idle' }, callbackResult: false,
    expectedObserved: {
      calls: [{ text: 'hello', delivery: 'idle' }],
      response: { jsonrpc: '2.0', id: 13, error: { code: -32602 } },
    },
  },
  {
    caseId: 'explicit-null', id: 14,
    params: { text: 'hello', delivery: null }, callbackResult: true,
    expectedObserved: {
      calls: [{ text: 'hello', delivery: 'next' }],
      response: { jsonrpc: '2.0', id: 14, result: { queued: true, delivery: 'next' } },
    },
  },
];

/** 既存 client の解釈を介さず、一要求を送り newline までの応答を取得する。 */
function rawRequest(socketPath: string, request: Record<string, unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let buffer = '';
    let settled = false;
    const finish = (error?: Error, response?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(response);
    };
    const timer = setTimeout(() => finish(new Error('trial response timed out')), 2_000);
    socket.on('error', (error) => finish(error));
    socket.on('close', () => {
      if (!settled) finish(new Error('trial socket closed before a complete response'));
    });
    socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      try {
        finish(undefined, JSON.parse(buffer.slice(0, newline)) as unknown);
      } catch (error) {
        finish(error instanceof Error ? error : new Error('invalid trial response'));
      }
    });
  });
}

/** error 本文だけを比較外とし、id、code、result、未知の属性は保持する。 */
function projectResponse(response: unknown): Record<string, unknown> {
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    throw new Error('trial response is not an object');
  }
  const projected = { ...response } as Record<string, unknown>;
  const error = projected.error;
  if (error && typeof error === 'object' && !Array.isArray(error)) {
    const fields = { ...error } as Record<string, unknown>;
    delete fields.message;
    projected.error = fields;
  }
  return projected;
}

/** 明示的な開始・結果解放・close の同期点。待ち時間の長さで順序を推測しない。 */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

/** ハング時だけ失敗させる上限。未受信の証拠をタイマー満了からは作らない。 */
async function bounded<T>(promise: Promise<T>): Promise<T> {
  let timer!: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('trial synchronization timed out')), 2_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** client 側だけを観測する raw socket。server の切断認識・書込みへの hook は持たない。 */
function openProbe(socketPath: string, id: number) {
  const response = deferred<unknown>();
  const closed = deferred<void>();
  // 切断例では response を待たない。失敗は捕捉し、通常例では元 Promise から検出する。
  void response.promise.catch(() => {});
  const responses: unknown[] = [];
  let buffer = '';
  let peerClosed = false;
  const socket = net.createConnection(socketPath);
  socket.on('error', (error) => response.reject(error));
  socket.on('close', () => {
    peerClosed = true;
    closed.resolve();
    if (responses.length === 0) response.reject(new Error('probe closed without a response'));
  });
  socket.on('connect', () => socket.write(`${JSON.stringify({
    jsonrpc: '2.0', id, method: 'operator.message.send', params: { text: 'hello' },
  })}\n`));
  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      try {
        const value: unknown = JSON.parse(line);
        responses.push(value);
        response.resolve(value);
      } catch (error) {
        response.reject(error instanceof Error ? error : new Error('invalid probe response'));
      }
      newline = buffer.indexOf('\n');
    }
  });
  return { socket, response: response.promise, closed: closed.promise, responses,
    isClosed: () => peerClosed };
}

describe('operator.message.send public-boundary trial observations (#1344; not design approval)', () => {
  it.each(cases)('$caseId: records raw response and independently observed callback calls', async (trial) => {
    const calls: CallbackInput[] = [];
    const events: unknown[] = [];
    const server = await startOpenQuestionControlServer({
      listOpenQuestions: () => [],
      answerOpenQuestion: async () => { throw new Error('unexpected answer path'); },
      sendOperatorMessage: (input) => {
        calls.push({ ...input });
        events.push({ event: 'callback-start', input: { ...input } });
        events.push({ event: 'callback-return', result: trial.callbackResult });
        return trial.callbackResult;
      },
    });
    try {
      const rawResponse = await rawRequest(server.socketPath, {
        jsonrpc: '2.0', id: trial.id, method: 'operator.message.send', params: trial.params,
      });
      events.push({ event: 'response-received', response: rawResponse });
      const observed = { calls, response: projectResponse(rawResponse) };
      console.info(`UDS_TRIAL ${JSON.stringify({
        caseId: trial.caseId, id: trial.id, params: trial.params,
        callbackResult: trial.callbackResult, observed, events,
      })}`);
      expect(observed).toEqual(trial.expectedObserved);

      // 同じ比較射影の値を一つ変えると一致が壊れる。製品コードは変異させない。
      expect({ ...observed, calls: [...calls, { text: 'extra', delivery: 'next' }] })
        .not.toEqual(trial.expectedObserved);
      if (calls.length > 0) {
        expect({ ...observed, calls: [{ ...calls[0], text: 'changed' }] })
          .not.toEqual(trial.expectedObserved);
        expect({ ...observed, calls: [{ ...calls[0], delivery: 'interrupt' }] })
          .not.toEqual(trial.expectedObserved);
      }
      expect({ ...observed, response: { ...observed.response, id: trial.id + 1 } })
        .not.toEqual(trial.expectedObserved);
      expect({ ...observed, response: { jsonrpc: '2.0', id: trial.id, error: { code: -32603 } } })
        .not.toEqual(trial.expectedObserved);
    } finally {
      await server.close();
    }
  });

  it.each([
    { caseId: 'deferred-result', id: 21, disconnect: false },
    { caseId: 'peer-disconnect', id: 22, disconnect: true },
  ])('$caseId: separates waiting, external result and peer reception', async (trial) => {
    const started = deferred<void>();
    const result = deferred<boolean>();
    const continued = deferred<void>();
    const calls: CallbackInput[] = [];
    const events: unknown[] = [];
    let callbackContinued = false;
    const server = await startOpenQuestionControlServer({
      listOpenQuestions: () => [],
      answerOpenQuestion: async () => { throw new Error('unexpected answer path'); },
      sendOperatorMessage: async (input) => {
        calls.push({ ...input });
        events.push({ event: 'callback-start', input: { ...input } });
        started.resolve();
        const value = await result.promise;
        callbackContinued = true;
        events.push({ event: 'callback-continued', result: value });
        continued.resolve();
        return value;
      },
    });
    const probe = openProbe(server.socketPath, trial.id);
    try {
      await bounded(started.promise);
      if (trial.disconnect) {
        probe.socket.destroy();
        await bounded(probe.closed);
        events.push({ event: 'client-close' });
      }
      // 有限の観測点でしかない。確定前に一般に応答しないという保証へ強めない。
      await new Promise<void>((resolve) => setImmediate(resolve));
      const beforeResult = {
        receivedCount: probe.responses.length, callbackContinued,
        peerClosed: probe.isClosed(),
      };
      events.push({ event: 'checkpoint-before-result', ...beforeResult });
      events.push({ event: 'release-result', value: true });
      result.resolve(true);
      await bounded(continued.promise);
      if (!trial.disconnect) {
        const response = await bounded(probe.response);
        events.push({ event: 'response-received', response });
      }
      await bounded(server.close());
      events.push({ event: 'request-drain-completed' });
      const observed = {
        calls, beforeResult, callbackContinued,
        responses: probe.responses.map(projectResponse),
      };
      const expectedObserved = {
        calls: [{ text: 'hello', delivery: 'next' }],
        beforeResult: { receivedCount: 0, callbackContinued: false, peerClosed: trial.disconnect },
        callbackContinued: true,
        responses: trial.disconnect ? [] : [
          { jsonrpc: '2.0', id: trial.id, result: { queued: true, delivery: 'next' } },
        ],
      };
      console.info(`UDS_TRIAL_ASYNC ${JSON.stringify({ caseId: trial.caseId, id: trial.id,
        params: { text: 'hello' }, callbackResult: true, observed, events })}`);
      expect(observed).toEqual(expectedObserved);
      // 新しい観測区別の感度。内部候補の時点は比較対象へ紛れ込ませない。
      expect({ ...observed, beforeResult: { ...beforeResult, receivedCount: 1 } })
        .not.toEqual(expectedObserved);
      expect({ ...observed, beforeResult: { ...beforeResult, peerClosed: !trial.disconnect } })
        .not.toEqual(expectedObserved);
      expect({ ...observed, callbackContinued: false }).not.toEqual(expectedObserved);
      expect({ ...observed, responses: trial.disconnect ? [
        { jsonrpc: '2.0', id: trial.id, result: { queued: true, delivery: 'next' } },
      ] : [] }).not.toEqual(expectedObserved);
    } finally {
      result.resolve(true);
      probe.socket.destroy();
      await server.close();
    }
  });
});
