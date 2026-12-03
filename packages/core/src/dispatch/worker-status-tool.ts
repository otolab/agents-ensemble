import type { ConductorToolSet } from '../conductor/conductor-tool.js';
import type { AcpProcessDiagnostic } from '../acp/acp-process-diagnostics.js';
import type { WorkerRuntime } from '../runtime/worker-runtime.js';
import type { WorkerFailureRecord } from '../runtime/types.js';
import type {
  WorkerSessionStatusSummary,
  WorkerStatusDetail,
} from '../runtime/worker-status.js';
import { yamlToolResult } from './yaml-tool-result.js';

export interface WorkerStatusToolOptions {
  runtime: WorkerRuntime;
  workerNames: string[];
  getWorkerFailures: () => WorkerFailureRecord[];
  getProcessDiagnostic?: (worker: string) => AcpProcessDiagnostic | undefined;
}

export function createWorkerStatusTools(
  options: WorkerStatusToolOptions,
): ConductorToolSet {
  const workerEnum =
    options.workerNames.length > 0 ? options.workerNames : ['__none__'];

  return {
    list_workers: {
      name: 'list_workers',
      description:
        'List all profile workers and harness summary. Worker `state` uses lifecycle vocabulary (sleeping/attaching/idle/processing/failed); `sleeping` means registered but not ACP-attached. TUI maps sleeping to `sleep` and attaching|processing to `running`. Includes queue depth and runningCount. Use for operator status questions — do not prompt_worker for status checks.',
      inputSchema: {
        type: 'object',
        properties: {},
      },
      async execute() {
        const summary = buildSessionSummary(options);
        return yamlToolResult('list_workers', summary);
      },
    },
    get_worker_status: {
      name: 'get_worker_status',
      description:
        'Read one worker harness status in detail (`state` is lifecycle vocabulary: sleeping/attaching/idle/processing/failed). Use after list_workers when you need queue preview or preempt/cancel flags.',
      inputSchema: {
        type: 'object',
        properties: {
          worker: {
            type: 'string',
            enum: workerEnum,
            description: 'Profile worker name (e.g. implementer, reviewer)',
          },
        },
        required: ['worker'],
      },
      async execute(args) {
        const worker = String(args.worker ?? '').trim();
        if (!worker) {
          throw new Error('get_worker_status requires worker');
        }

        const detail = options.runtime.getWorkerStatus(worker);
        if (!detail) {
          throw new Error(`get_worker_status: worker "${worker}" not found`);
        }

        const failure = latestWorkerFailure(options.getWorkerFailures(), worker);
        const diagnostic = options.getProcessDiagnostic?.(worker);
        const payload: WorkerStatusDetail & {
          processDiagnostic?: Omit<AcpProcessDiagnostic, 'stderr'> & { stderr: Omit<AcpProcessDiagnostic['stderr'], 'tail'> };
          lastFailure?: {
            scope?: 'worker' | 'recreate';
            failureStage?: string;
            acpSessionId?: string;
            restartSessionId?: string;
            error: string;
          };
        } = {
          ...detail,
          ...(diagnostic ? { processDiagnostic: {
            attemptId: diagnostic.attemptId,
            observedAt: diagnostic.observedAt,
            identity: diagnostic.identity,
            outcome: diagnostic.outcome,
            exitCode: diagnostic.exitCode,
            signal: diagnostic.signal,
            stderr: { state: diagnostic.stderr.state, truncated: diagnostic.stderr.truncated },
          } } : {}),
          ...(failure
            ? {
                lastFailure: {
                  scope: failure.scope === 'recreate' ? 'recreate' : 'worker',
                  ...(failure.failureStage
                    ? { failureStage: failure.failureStage }
                    : {}),
                  ...(failure.acpSessionId
                    ? { acpSessionId: failure.acpSessionId }
                    : {}),
                  ...(failure.restartSessionId
                    ? { restartSessionId: failure.restartSessionId }
                    : {}),
                  error: failure.error,
                },
              }
            : {}),
        };

        return yamlToolResult('get_worker_status', payload);
      },
    },
  };
}

function buildSessionSummary(
  options: WorkerStatusToolOptions,
): WorkerSessionStatusSummary {
  const failures = options
    .getWorkerFailures()
    .filter((failure) => failure.scope !== 'round');
  return {
    runningCount: options.runtime.runningCount,
    attachedCount: options.runtime.attachedCount,
    attachInFlight: options.runtime.attachInFlightCount,
    workerFailureCount: failures.length,
    workers: options.runtime.listWorkerStatuses(),
  };
}

function latestWorkerFailure(
  failures: WorkerFailureRecord[],
  workerName: string,
): WorkerFailureRecord | undefined {
  return [...failures]
    .reverse()
    .find(
      (failure) =>
        failure.name === workerName && failure.scope !== 'round',
    );
}
