import { AcpBridge } from '../../../src/acp/acp-bridge.js';
import { AcpClient } from '../../../src/acp/acp-client.js';
import {
  startFakeAcpServer,
  type FakeAcpPromptResult,
} from '../../../src/acp/testing/fake-acp-server.js';
import { createInProcessStreamPair } from '../../../src/acp/testing/stream-pair.js';

/** runConductorSession の ACP 前提検証を in-process bridge テスト向けに満たす。 */
export const IN_PROCESS_DEFAULT_ACP = {
  defaultAcpCommand: process.execPath,
};

export const PING_SYSTEM_PROMPT =
  'これは接続テストです。調査・編集はせず、応答に pong とだけ含めて終了してください。';

/** 明示的に選択するテストだけで使用する標準 ACP 候補。 */
export const STANDARD_PERMISSION_PARAMS = {
  toolName: 'test-tool',
  options: [
    { optionId: 'fixture-allow', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'fixture-reject', name: 'Reject once', kind: 'reject_once' },
  ],
};

export interface InProcessAcpBridgeOptions {
  /** Fake ACP が session/prompt 前に session/request_permission を送る */
  requestPermissionOnPrompt?: boolean;
  /** permission が未解決でも Fake ACP の session/prompt を完了させる */
  permissionRequestDoesNotBlockPrompt?: boolean;
  /** 実際の ACP permission params と同じ形を通す fixture。 */
  permissionParams?: Record<string, unknown>;
  /** permission request の直前に送る tool-call update fixture。 */
  toolCallUpdatesBeforePermission?: Array<Record<string, unknown>>;
  /** Fake ACP が受け取った permission 応答を観測する。 */
  onPermissionResponse?: (decision: unknown) => void;
}

export async function createInProcessAcpBridge(
  onPrompt?: (params: {
    sessionId: string;
    prompt: unknown;
    notify: (method: string, params: unknown) => void;
  }) => FakeAcpPromptResult | Promise<FakeAcpPromptResult>,
  options?: InProcessAcpBridgeOptions,
): Promise<AcpBridge> {
  const streams = createInProcessStreamPair();
  startFakeAcpServer({
    readable: streams.serverReadable,
    writable: streams.serverWritable,
    requestPermissionOnPrompt: options?.requestPermissionOnPrompt,
    permissionRequestDoesNotBlockPrompt:
      options?.permissionRequestDoesNotBlockPrompt,
    permissionParams: options?.permissionParams,
    toolCallUpdatesBeforePermission: options?.toolCallUpdatesBeforePermission,
    onPermissionResponse: options?.onPermissionResponse,
    onPrompt: onPrompt ?? (async ({ notify, sessionId }) => {
      notify('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'pong' },
        },
      });
      return { stopReason: 'end_turn' };
    }),
  });

  const client = AcpClient.create({
    readable: streams.clientReadable,
    writable: streams.clientWritable,
  });
  await client.connect();
  return AcpBridge.fromClient(client);
}

export const TEST_ISSUE = {
  owner: 'org',
  repo: 'repo',
  number: 1,
  url: 'https://github.com/org/repo/issues/1',
} as const;

export const TEST_WORKTREE = {
  path: '/tmp/ensemble-integration/issue-1',
  branch: 'ensemble/issue-1',
  issue: TEST_ISSUE,
} as const;
