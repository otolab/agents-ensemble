import { resolvePiAcpSessionMapPaths, validatePiAcpSessionMap } from '../acp/pi-session-map.js';
import type { PermissionInputTarget } from '../permission/permission-input-scope.js';
import { bindJudgeRecordWorkerEnv, judgeRecordContext, JUDGE_RECORD_CONTEXT_ENV } from '../session/judge-record-runtime.js';
import { judgeRecordStore } from '../session/judge-record-store.js';
import { readJudgeRecordingSetting } from '../pi/model-judge/recording-configuration.js';
import type { JudgeReadTarget } from './read-judge-records-tool.js';
import type { JudgeRecordReference } from '../session/judge-record-reference.js';

/** The reference was selected from the owner's saved store, not supplied by the tool caller. */
export async function savedJudgeReadTarget(reference: JudgeRecordReference, agentDir: string,
  stream: 'worker' | 'harness' = 'worker'): Promise<JudgeReadTarget | undefined> {
  if (!validatePiAcpSessionMap(resolvePiAcpSessionMapPaths(reference.protectedRoot).upstreamPath,
    { sessionId: reference.scope.workerSessionId, cwd: reference.acpCwd }, [reference.protectedRoot])) return;
  const setting = await readJudgeRecordingSetting(agentDir);
  return { store: judgeRecordStore(reference.protectedRoot, reference.scope, stream), isCurrent: () => true, diagnostics: () => ({ setting }) };
}

/** Runtime target and launch environment are supplied by the harness, never by tool arguments or log rows. */
export async function conductorJudgeReadTarget(env: NodeJS.ProcessEnv | undefined,
  getCurrent: () => PermissionInputTarget | undefined, stream: 'worker' | 'harness' = 'worker'): Promise<JudgeReadTarget | undefined> {
  const target = getCurrent();
  if (!target) return;
  const sessionId = target.session.sessionId;
  const bridge = target.session.bridge;
  const bound = judgeRecordContext(bindJudgeRecordWorkerEnv(env, target.workerId)?.[JUDGE_RECORD_CONTEXT_ENV], sessionId);
  if (!bound || bound.context.protectedRoot !== env?.HOME) return;
  const root = bound.context.protectedRoot;
  if (!validatePiAcpSessionMap(resolvePiAcpSessionMapPaths(root).upstreamPath,
    { sessionId, cwd: target.session.acpCwd }, [root])) return;
  const setting = await readJudgeRecordingSetting(bound.context.agentDir);
  return {
    store: judgeRecordStore(root, bound.scope, stream),
    diagnostics: () => ({ setting }),
    isCurrent: () => {
      const current = getCurrent();
      return current?.workerId === target.workerId && current.session === target.session
        && current.session.sessionId === sessionId && current.session.bridge === bridge;
    },
  };
}
