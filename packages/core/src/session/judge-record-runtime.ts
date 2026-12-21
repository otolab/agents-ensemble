import { isAbsolute, resolve } from 'node:path';
import { isJudgeRecordScope, type JudgeRecordScope } from './judge-record.js';
import { createJudgeRecordSink, createJudgeRecordBuffer, judgeRecordStore } from './judge-record-store.js';
import { readJudgeRecordingSetting, type JudgeRecordingSetting } from '../pi/model-judge/recording-configuration.js';

/** Internal launch provenance, not a model-facing argument or an authentication mechanism. */
export const JUDGE_RECORD_CONTEXT_ENV = 'ENSEMBLE_PI_JUDGE_RECORD_CONTEXT';
export interface JudgeRecordLaunchContext {
  protectedRoot: string;
  agentDir: string;
  workspace: JudgeRecordScope['workspace'];
  conductorSessionId: string;
  /** Harness profile key used to select this worker in the existing canonical resume store. */
  workerName?: string;
  /** Set only by ConductorSession from resolveUserEnsembleRoot(), never copied from profile acp.env.
   * Readers derive the canonical store with the fixed workspace/conductor identity and verify its contents. */
  harnessUserRoot?: string;
}
export interface BoundJudgeRecordContext extends JudgeRecordLaunchContext { workerId: string }

export function judgeRecordContext(source: string | undefined, workerSessionId: string):
  { context: BoundJudgeRecordContext; scope: JudgeRecordScope } | undefined {
  try {
    if (!source || Buffer.byteLength(source) > 16 * 1024) return;
    const context = JSON.parse(source) as BoundJudgeRecordContext;
    if (!context || typeof context !== 'object' || typeof context.protectedRoot !== 'string'
      || !isAbsolute(context.protectedRoot) || resolve(context.protectedRoot) !== context.protectedRoot
      || typeof context.agentDir !== 'string' || !isAbsolute(context.agentDir)
      || (context.workerName !== undefined && (typeof context.workerName !== 'string' || !context.workerName.trim() || Buffer.byteLength(context.workerName) > 512))
      || (context.harnessUserRoot !== undefined && (typeof context.harnessUserRoot !== 'string' || !isAbsolute(context.harnessUserRoot)
        || resolve(context.harnessUserRoot) !== context.harnessUserRoot))) return;
    const scope = { workspace: context.workspace, conductorSessionId: context.conductorSessionId,
      workerId: context.workerId, workerSessionId };
    if (!isJudgeRecordScope(scope)) return;
    return { context, scope };
  } catch { return; }
}

/** Runtime assigns the worker ID before attach; never accept it from profile env. */
export function bindJudgeRecordWorkerEnv(env: NodeJS.ProcessEnv | undefined, workerId: string): NodeJS.ProcessEnv | undefined {
  if (env?.ENSEMBLE_PI_BUILTIN_RUNTIME !== '1') return env;
  try {
    const source = env[JUDGE_RECORD_CONTEXT_ENV];
    if (!source || Buffer.byteLength(source) > 16 * 1024) return env;
    const candidate = { ...JSON.parse(source), workerId };
    if (!judgeRecordContext(JSON.stringify(candidate), 'validation-only')) return env;
    return { ...env, [JUDGE_RECORD_CONTEXT_ENV]: JSON.stringify(candidate) };
  } catch { return env; }
}

/** A bounded admission queue includes configuration IO. Disabled/unreadable settings skip writes without affecting decisions. */
export function createConfiguredJudgeRecorder(store: ReturnType<typeof judgeRecordStore>, agentDir: string) {
  let setting: JudgeRecordingSetting | { enabled: false; reason: 'not_checked' } = { enabled: false, reason: 'not_checked' };
  let skipped = 0;
  let persisted = 0;
  const sink = createJudgeRecordSink(store);
  const buffer = createJudgeRecordBuffer({ scope: store.scope, append: async (line) => {
    setting = await readJudgeRecordingSetting(agentDir);
    if (!setting.enabled) { skipped++; return; }
    await sink.append(line);
    persisted++;
  } });
  return {
    enqueue: buffer.enqueue,
    close() { buffer.close(); void buffer.drain().finally(sink.release); },
    drain: buffer.drain,
    diagnostics: () => {
      const { written: processed, ...stats } = buffer.stats();
      return { ...stats, processed, persisted, skipped, setting };
    },
  };
}
