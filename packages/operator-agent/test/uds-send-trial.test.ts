import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi, type MockInstance } from 'vitest';
import { resolveEnsemblePaths } from '@agents-ensemble/core/operator-runtime';
import { SESSION_RESUME_STORE_VERSION } from '../../core/src/session/session-resume-store.js';
// 公開 src/index.ts の export を通す。製品 client / transport は mock しない。
import { createSendOperatorMessageTool } from '../src/index.js';

const scratch = resolve(dirname(fileURLToPath(import.meta.url)), '../../../.tmp');
const normalLine = '{"jsonrpc":"2.0","id":1,"result":{"queued":true,"delivery":"next"}}';
const remoteLine = '{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"shutting down"}}';
const idleLine = '{"jsonrpc":"2.0","id":1,"result":{"queued":true,"delivery":"idle"}}';
const falseLine = '{"jsonrpc":"2.0","id":1,"result":{"queued":false,"delivery":"next"}}';
const wrongIdLine = '{"jsonrpc":"2.0","id":2,"result":{"queued":true,"delivery":"next"}}';

type TrialCase = { name: string; text: string; peer: string; delivery?: 'idle'; listen?: false; missingSocket?: boolean };

// 最初の5例の後、判断の異なる4例を追加。Lean に同じ raw args / line を並記する。
const cases: TrialCase[] = [
  { name: 'normal', text: 'hello', peer: normalLine },
  { name: 'blank', text: '   ', peer: normalLine },
  { name: 'connect-fail', text: 'hello', peer: 'missing' },
  { name: 'peer-end', text: 'hello', peer: 'end' },
  { name: 'remote-error', text: 'hello', peer: remoteLine },
  { name: 'spaced-idle', text: ' hello ', delivery: 'idle', listen: false, peer: idleLine },
  { name: 'socket-missing', text: 'hello', missingSocket: true, peer: normalLine },
  { name: 'false-result', text: 'hello', peer: falseLine },
  { name: 'wrong-id', text: 'hello', peer: wrongIdLine },
];

type Observation = {
  clientStarts: number;
  peerConnections: number;
  received: unknown[];
  result: unknown;
  // generic Error の属性なしを unknown に読み替えず、そのまま記録する。
  errorAttributes?: { name: string; outcome: unknown; reason: unknown; rpcCode: unknown };
};

// [観測] 独立実行で得た値の固定記録。Lean の予測から生成しない。
// このテストの成功は記録との差がないことだけを示し、設計への適合判定ではない。
const nextRequest = { jsonrpc: '2.0', id: 1, method: 'operator.message.send',
  params: { text: 'hello', delivery: 'next' } };
const idleRequest = { jsonrpc: '2.0', id: 1, method: 'operator.message.send',
  params: { text: 'hello', delivery: 'idle' } };
const noAttributes = { name: 'Error', outcome: null, reason: null, rpcCode: null };
const recorded: Record<string, Observation> = {
  normal: { clientStarts: 1, peerConnections: 1, received: [nextRequest],
    result: { kind: 'returned', value: { queued: true, delivery: 'next' } } },
  blank: { clientStarts: 0, peerConnections: 0, received: [],
    result: { kind: 'localError', field: 'text' }, errorAttributes: noAttributes },
  'connect-fail': { clientStarts: 1, peerConnections: 0, received: [],
    result: { kind: 'transport', outcome: 'not_sent', reason: 'connection' },
    errorAttributes: { name: 'OpenQuestionControlTransportError', outcome: 'not_sent', reason: 'connection', rpcCode: null } },
  'peer-end': { clientStarts: 1, peerConnections: 1, received: [nextRequest],
    result: { kind: 'transport', outcome: 'unknown', reason: 'other' },
    errorAttributes: { name: 'OpenQuestionControlTransportError', outcome: 'unknown', reason: 'other', rpcCode: null } },
  'remote-error': { clientStarts: 1, peerConnections: 1, received: [nextRequest],
    result: { kind: 'remote', code: -32000 },
    errorAttributes: { name: 'OpenQuestionControlRemoteError', outcome: null, reason: null, rpcCode: -32000 } },
  'spaced-idle': { clientStarts: 1, peerConnections: 1, received: [idleRequest],
    result: { kind: 'returned', value: { queued: true, delivery: 'idle' } } },
  'socket-missing': { clientStarts: 0, peerConnections: 0, received: [],
    result: { kind: 'localError', field: 'socket' }, errorAttributes: noAttributes },
  'false-result': { clientStarts: 1, peerConnections: 1, received: [nextRequest],
    result: { kind: 'returned', value: { queued: false, delivery: 'next' } } },
  'wrong-id': { clientStarts: 1, peerConnections: 1, received: [nextRequest],
    result: { kind: 'invalidResponse' }, errorAttributes: noAttributes },
};

async function observe(item: TrialCase): Promise<Observation> {
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(join(scratch, 'uds-send-'));
  // macOS の sockaddr_un 上限を避ける短い相対パス。作業領域は .tmp の中。
  const socketPath = relative(process.cwd(), join(root, 's'));
  const received: unknown[] = [];
  const sockets = new Set<net.Socket>();
  let peerConnections = 0;
  let server: net.Server | undefined;
  let connectionSpy: MockInstance<typeof net.createConnection> | undefined;
  try {
    if (item.peer !== 'missing') {
      server = net.createServer((socket) => {
        peerConnections++;
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
        let buffer = '';
        socket.on('data', (chunk) => {
          buffer += chunk.toString('utf8');
          let receivedLine = false;
          while (buffer.includes('\n')) {
            const newline = buffer.indexOf('\n');
            received.push(JSON.parse(buffer.slice(0, newline)));
            buffer = buffer.slice(newline + 1);
            receivedLine = true;
          }
          if (receivedLine && !socket.writableEnded) {
            if (item.peer === 'end') socket.end();
            else socket.end(`${item.peer}\n`);
          }
        });
      });
      const listening = once(server, 'listening');
      server.listen(socketPath);
      await listening;
    }
    const storePath = resolveEnsemblePaths({ repoRoot: root, userEnsembleRoot: root }).canonicalSessionResumeStorePath(
      'https://github.com/org/repo/issues/3', 'agent-send',
    );
    await mkdir(dirname(storePath), { recursive: true });
    // 静的 fixture。保存・所有権・session 探索規則の正しさを検査するものではない。
    await writeFile(storePath, JSON.stringify({
      version: SESSION_RESUME_STORE_VERSION,
      conductorAgentId: 'agent-send', issueUrl: 'https://github.com/org/repo/issues/3',
      repoRoot: root, profile: { workers: [] }, openQuestions: [], sequence: 0,
      workers: {}, ...(item.missingSocket ? {} : { harnessSocketPath: socketPath }), updatedAt: 1,
    }));
    const tool = createSendOperatorMessageTool({ userEnsembleRoot: root });
    // 既存実装を呼ぶ spy。callback の順序を書き換えたり scheduler を作ったりしない。
    connectionSpy = vi.spyOn(net, 'createConnection');
    let result: unknown;
    let errorAttributes: Observation['errorAttributes'];
    try {
      const returned = await tool.execute({ conductorAgentId: 'agent-send', text: item.text,
        ...(item.delivery ? { delivery: item.delivery } : {}),
        ...(item.listen === false ? { listen: false } : {}) });
      const text = returned.content.find((part) => part.type === 'text');
      expect(text?.type).toBe('text');
      if (!text || text.type !== 'text') throw new Error('missing text content');
      expect(JSON.parse(text.text)).toEqual(returned.structuredContent);
      result = { kind: 'returned', value: returned.structuredContent };
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      const attributes = error as Error & { outcome?: string; reason?: string; rpcCode?: number };
      errorAttributes = {
        name: error.name, outcome: attributes.outcome ?? null,
        reason: attributes.reason ?? null, rpcCode: attributes.rpcCode ?? null,
      };
      if (error.name === 'OpenQuestionControlTransportError') {
        result = { kind: 'transport', outcome: attributes.outcome, reason: attributes.reason };
      } else if (error.name === 'OpenQuestionControlRemoteError') {
        result = { kind: 'remote', code: attributes.rpcCode };
      } else if (error.message === 'text must be a non-empty string.') {
        result = { kind: 'localError', field: 'text' };
      } else if (error.message === 'Session agent-send has no recorded live control socket.') {
        result = { kind: 'localError', field: 'socket' };
      } else if (error.message === 'Invalid Open Question control response.') {
        result = { kind: 'invalidResponse' };
      } else throw error;
    }
    return { clientStarts: connectionSpy.mock.calls.length, peerConnections, received, result,
      ...(errorAttributes ? { errorAttributes } : {}) };
  } finally {
    connectionSpy?.mockRestore();
    for (const socket of sockets) socket.destroy();
    if (server?.listening) await new Promise<void>((done, reject) => server!.close((error) => error ? reject(error) : done()));
    await rm(root, { recursive: true, force: true });
  }
}

describe('UDS send 下部書き起こしの有限観測（#1345）', () => {
  it('公開 tool と実 client を別々の peer 状況で動かし、入力・受信・返却を記録する', async () => {
    for (const item of cases) {
      const observed = await observe(item);
      console.log(JSON.stringify({ case: item.name,
        input: { conductorAgentId: 'agent-send', text: item.text,
          delivery: item.delivery ?? null, listen: item.listen ?? null },
        endpoint: item.missingSocket ? 'missingSocket' : 'socket', peer: item.peer, observed }));
      // 件数・値・欠落属性を保持する。Lean との比較自体は ContractChecks との並記。
      expect(observed, item.name).toEqual(recorded[item.name]);
      // 実測した射影の値を変えると比較が壊れる、局所的な感度確認。
      expect({ ...observed, clientStarts: observed.clientStarts + 1 }).not.toEqual(recorded[item.name]);
      if (item.name === 'normal') {
        expect({ ...observed, result: { kind: 'returned', value: { queued: false, delivery: 'next' } } }).not.toEqual(recorded[item.name]);
        expect({ ...observed, received: [{ ...nextRequest, params: { text: 'changed', delivery: 'next' } }] }).not.toEqual(recorded[item.name]);
      }
      if (item.name === 'spaced-idle') {
        expect({ ...observed, result: { kind: 'returned', value: { queued: true, delivery: 'next' } } }).not.toEqual(recorded[item.name]);
      }
      if (item.name === 'peer-end') {
        expect({ ...observed, result: { kind: 'transport', outcome: 'not_sent', reason: 'other' } }).not.toEqual(recorded[item.name]);
      }
      if (item.name === 'wrong-id') {
        expect({ ...observed, errorAttributes: { ...noAttributes, outcome: 'unknown' } }).not.toEqual(recorded[item.name]);
      }
    }
  });
});
