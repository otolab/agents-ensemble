import { resolvePiAcpSessionMapPaths, validatePiAcpSessionMap } from '../acp/pi-session-map.js';
import type { PermissionInputTarget } from '../permission/permission-input-scope.js';
import { bindJudgeRecordWorkerEnv, judgeRecordContext, JUDGE_RECORD_CONTEXT_ENV } from '../session/judge-record-runtime.js';
import { judgeRecordStore } from '../session/judge-record-store.js';
import { readJudgeRecordingSetting } from '../pi/model-judge/recording-configuration.js';
import type { JudgeReadTarget } from './read-judge-records-tool.js';

/** Runtime target and launch environment are supplied by the harness, never by tool arguments or log rows. */
export async function conductorJudgeReadTarget(env: NodeJS.ProcessEnv | undefined,
  getCurrent: () => PermissionInputTarget | undefined): Promise<JudgeReadTarget | undefined> {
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
    store: judgeRecordStore(root, bound.scope, 'worker'),
    diagnostics: () => ({ setting }),
    isCurrent: () => {
      const current = getCurrent();
      return current?.workerId === target.workerId && current.session === target.session
        && current.session.sessionId === sessionId && current.session.bridge === bridge;
    },
  };
}
