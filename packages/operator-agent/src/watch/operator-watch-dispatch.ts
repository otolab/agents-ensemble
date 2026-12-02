import { randomUUID } from 'node:crypto';
import { assertConductorDispatchValue } from '@agents-ensemble/core/operator-runtime';
import type { OperatorDispatchBatch, OperatorDispatchEvent } from '../dispatch/operator-dispatch.js';
import { mergeWatchStates, partitionWatchState, type OperatorWatchState } from './operator-watch-state.js';
import { saveWatchStateSync } from './watch-state-store.js';
import { requireNonEmptyString } from './operator-watch-validation.js';
import type { OperatorWatchPool } from './types.js';
import type { WatchPollContext } from './operator-watch-poll.js';
import type { createSchedulingEventWriter } from '../dispatch/operator-scheduling-events.js';

export interface WatchDispatchContext extends WatchPollContext {
  readonly syncPendingReportsToQueue: () => void;
  readonly eventWriter: ReturnType<typeof createSchedulingEventWriter>;
  readonly recordQueued: (
    report: OperatorWatchState['pendingReports'][number],
    evidence?: { phase: 'idle' | 'running'; ageMs: number; thresholdMs: number },
  ) => void;
}

const acknowledgeCommittedIds = Symbol('acknowledgeCommittedIds');
const capturedAckIds = new WeakMap<readonly OperatorDispatchEvent[], readonly string[]>();
const capturedRetryBatches = new WeakMap<readonly OperatorDispatchEvent[], OperatorDispatchBatch>();
const committedBatches = new WeakMap<OperatorDispatchBatch, {
  sourceKey: string; batchId: string | undefined; payload: string | undefined;
  events: readonly OperatorDispatchEvent[]; types: readonly string[]; reportIds: readonly (string | undefined)[];
  conductorIds: readonly (string | undefined)[]; reportTypes: readonly (string | undefined)[];
  frozenIds: readonly (string | undefined)[]; frozenPayloads: readonly (string | undefined)[];
}>();

function captureCommittedBatch(batch: OperatorDispatchBatch): void {
  assertConductorDispatchValue(batch);
  committedBatches.set(batch, {
    sourceKey: batch.sourceKey, batchId: batch.batchId, payload: batch.payload,
    events: [...batch.events], types: batch.events.map(event => event.type),
    reportIds: batch.events.map(event => event.type === 'report' ? event.reportId : undefined),
    conductorIds: batch.events.map(event => event.type === 'report' ? event.conductorAgentId : undefined),
    reportTypes: batch.events.map(event => event.type === 'report' ? event.reportType : undefined),
    frozenIds: batch.events.map(event => event.type === 'report' ? event.frozenBatchId : undefined),
    frozenPayloads: batch.events.map(event => event.type === 'report' ? event.frozenPayload : undefined),
  });
}

/** Location captured at commit, not read from a possibly mutated event. */
export function committedReportBatchLocation(batch: OperatorDispatchBatch): string | undefined {
  const id = committedBatches.get(batch)?.batchId;
  return id && /^[a-zA-Z0-9-]{1,128}$/.test(id) ? id : undefined;
}

/** Isolation-only identities secured at durable commit, including reports added under the lock. */
export function committedReportReferences(batch: OperatorDispatchBatch): readonly OperatorDispatchEvent[] | undefined {
  return committedBatches.get(batch)?.events;
}

/** Ensure IDs and references still match the actual durable commit, not a later mutation. */
export function assertCommittedReportBatch(pool: OperatorWatchPool, batch: OperatorDispatchBatch): void {
  if (!(pool as OperatorWatchPool & Partial<CommittedIdAcknowledger>)[acknowledgeCommittedIds]) return;
  assertCapturedBatch(batch);
}

function assertCapturedBatch(batch: OperatorDispatchBatch): void {
  const committed = committedBatches.get(batch);
  if (!committed) throw new Error('Committed watch batch identity is unavailable; inspect its frozen state.');
  if (batch.sourceKey !== committed.sourceKey || batch.batchId !== committed.batchId || batch.payload !== committed.payload ||
      batch.events.length !== committed.events.length || batch.events.some((event, i) =>
        event !== committed.events[i] || event.type !== committed.types[i] ||
        (event.type === 'report' ? event.reportId : undefined) !== committed.reportIds[i] ||
        (event.type === 'report' ? event.conductorAgentId : undefined) !== committed.conductorIds[i] ||
        (event.type === 'report' ? event.reportType : undefined) !== committed.reportTypes[i] ||
        (event.type === 'report' ? event.frozenBatchId : undefined) !== committed.frozenIds[i] ||
        (event.type === 'report' ? event.frozenPayload : undefined) !== committed.frozenPayloads[i])) {
    throw new Error('Committed watch batch identity changed; inspect its frozen state before resuming.');
  }
}

type CommittedIdAcknowledger = { [acknowledgeCommittedIds]: true };

/** Internal, payload-independent ack for IDs captured immediately before send. */
export async function acknowledgeCommittedReports(
  pool: OperatorWatchPool,
  ids: readonly string[],
  originalEvents: readonly OperatorDispatchEvent[],
): Promise<void> {
  const internal = pool as OperatorWatchPool & Partial<CommittedIdAcknowledger>;
  if (internal[acknowledgeCommittedIds]) {
    capturedAckIds.set(originalEvents, ids);
    try { await pool.acknowledge(originalEvents); }
    finally { capturedAckIds.delete(originalEvents); }
    return;
  }
  // Test/custom pools do not have the private operation. Do not guess if their
  // original identities or values have changed since send.
  assertConductorDispatchValue(originalEvents);
  const current = originalEvents.flatMap(event => event.type === 'report' && event.reportId ? [event.reportId] : []);
  if (current.length !== ids.length || current.some((id, i) => id !== ids[i])) {
    throw new Error('Committed report identities changed; acknowledgement requires manual reconciliation.');
  }
  await pool.acknowledge(originalEvents);
}

/** Carry the committed identity into the private lock-scoped retry guard. */
export async function recordCommittedReportRetry(
  pool: OperatorWatchPool, batch: OperatorDispatchBatch, retryReadyAt: number,
): Promise<void> {
  assertConductorDispatchValue(batch);
  assertCommittedReportBatch(pool, batch);
  const events = batch.events;
  capturedRetryBatches.set(events, batch);
  try { await pool.recordRetry?.(events, retryReadyAt); }
  finally { capturedRetryBatches.delete(events); }
}

export function createWatchDispatchOperations(
  context: WatchDispatchContext,
): Pick<OperatorWatchPool, 'acknowledge' | 'enqueueIdleCandidate' | 'commitBatch' | 'recordRetry'> & CommittedIdAcknowledger {
  const {
    options, eventWriter, withStateLock, persist, retainReadyBatch, recordQueued,
    issueUrlById, pathById, statePaths, unassignedStateByPath,
  } = context;
  const acknowledgeIds = async (ids: readonly string[]) => {
      const acknowledged = new Set(ids);
      if (acknowledged.size === 0) return;
      await withStateLock(async () => {
        const removed = context.state.pendingReports.filter(
          (report) => acknowledged.has(report.reportId),
        );
        const remaining = context.state.pendingReports.filter(
          (report) => !acknowledged.has(report.reportId),
        );
        if (remaining.length === context.state.pendingReports.length) return;
        context.state.pendingReports = remaining;
        await persist();
        const ackedAt = Date.now();
        for (const report of removed) {
          eventWriter.record({
            type: 'report.acked', ts: ackedAt, reportId: report.reportId,
            firstQueuedAt: report.firstQueuedAt, ackedAt,
          });
        }
      });
      options.dispatchQueue.discardQueuedReports?.([...acknowledged]);
  };
  return {
    [acknowledgeCommittedIds]: true,
    async acknowledge(events) {
      await acknowledgeIds(capturedAckIds.get(events) ?? events.flatMap(event => event.type === 'report' && event.reportId ? [event.reportId] : []));
    },
    async enqueueIdleCandidate(input) {
      const conductorAgentId = requireNonEmptyString(
        input.conductorAgentId,
        'conductorAgentId',
      );
      const text = requireNonEmptyString(input.text, 'text');
      const issueUrl = issueUrlById.get(conductorAgentId);
      if (!issueUrl) {
        throw new Error(
          `Cannot enqueue an idle candidate for unassigned session ${conductorAgentId}.`,
        );
      }
      const reportId = randomUUID();
      const fingerprint = requireNonEmptyString(
        input.fingerprint,
        'fingerprint',
      );
      const admitted = await withStateLock(async (nextArrivalOrder) => {
        if (input.shouldAdmit && !input.shouldAdmit()) return false;
        const fingerprints =
          (context.state.idleCandidateFingerprints[conductorAgentId] ??= {});
        if (fingerprints[input.kind] === fingerprint) return false;
        const queuedAt = Date.now();
        const previousFingerprint = fingerprints[input.kind];
        fingerprints[input.kind] = fingerprint;
        retainReadyBatch(conductorAgentId, queuedAt);
        context.state.pendingReports.push({
          reportId,
          reportType: 'idle_candidate',
          conductorAgentId,
          issueUrl,
          text,
          debounceMs: 0,
          readyAt: queuedAt,
          arrivalOrder: nextArrivalOrder(),
          firstQueuedAt: queuedAt,
          priority: 'idle',
          // Eligibility begins when this process can actually admit the
          // candidate to the shared scheduler, after acquiring the profile
          // state lock. A caller-supplied timestamp must not age it while it
          // waits outside the scheduler.
          eligibleAt: queuedAt,
        });
        try {
          await persist();
        } catch (error) {
          context.state.pendingReports = context.state.pendingReports.filter(
            (report) => report.reportId !== reportId,
          );
          if (previousFingerprint === undefined) {
            delete fingerprints[input.kind];
            if (Object.keys(fingerprints).length === 0) {
              delete context.state.idleCandidateFingerprints[conductorAgentId];
            }
          } else {
            fingerprints[input.kind] = previousFingerprint;
          }
          throw error;
        }
        recordQueued(context.state.pendingReports.find((report) => report.reportId === reportId)!, input.evidence);
        return true;
      });
      return admitted ? reportId : undefined;
    },
    async commitBatch(batch, dispatchState) {
      // User input and already frozen retries do not need a new manifest.
      if (batch.sourceKey === 'user' || batch.batchId) {
        if (batch.batchId && dispatchState &&
          !options.dispatchQueue.isBatchCurrent(batch, dispatchState)) {
          return false;
        }
        return options.dispatchQueue.commitBatch(batch, batch.sourceKey === 'user' ? undefined : () => captureCommittedBatch(batch));
      }
      let committed = false;
      let durable = false;
      try {
        return await withStateLock(async () => {
          // Do not reconcile the refreshed durable state into the local queue:
          // reports from peers that are not yet locally visible belong to the
          // next batch. Capture local arrivals only after acquiring the lock.
          if (
            dispatchState &&
            !options.dispatchQueue.isBatchCurrent(batch, dispatchState)
          ) {
            return false;
          }
          return options.dispatchQueue.commitBatch(batch, () => {
            committed = true;
            const reports = batch.events.filter(
              (event): event is Extract<OperatorDispatchEvent, { type: 'report' }> =>
                event.type === 'report' && event.reportId !== undefined,
            );
            if (reports.length === 0) { captureCommittedBatch(batch); return; }
            if (!batch.batchId || !batch.payload) {
              throw new Error('A committed report batch must have a frozen id and payload.');
            }
            const reportsById = new Map(
              context.state.pendingReports.map((report) => [report.reportId, report]),
            );
            for (const event of reports) {
              const stored = reportsById.get(event.reportId!);
              if (!stored) {
                throw new Error(
                  `Pending report ${event.reportId} disappeared before its batch could be frozen.`,
                );
              }
              stored.arrivalOrder = event.arrivalOrder ?? stored.arrivalOrder;
              stored.firstQueuedAt = event.firstQueuedAt ?? stored.firstQueuedAt;
              stored.readyAt = event.readyAt;
              stored.priority = event.priority ?? stored.priority;
              stored.eligibleAt = event.eligibleAt ?? stored.eligibleAt;
              stored.frozenBatchId = batch.batchId;
              stored.frozenPayload = batch.payload;
              delete stored.retryReadyAt;
            }
            const path = pathById.get(reports[0]!.conductorAgentId);
            if (!path) throw new Error('Cannot persist a batch without its session state path.');
            const partitions = partitionWatchState(context.state, pathById, issueUrlById);
            const partition = partitions.get(path);
            if (!partition) throw new Error('Cannot persist a batch without its session state.');
            const retained = unassignedStateByPath.get(path);
            // Synchronous atomic replacement makes the local capture and durable
            // freeze one event-loop operation: no report can arrive in between.
            saveWatchStateSync(path, retained ? mergeWatchStates(partition, retained) : partition);
            durable = true;
            captureCommittedBatch(batch);
            statePaths.add(path);
            eventWriter.record({
              type: 'batch.committed', ts: Date.now(), batchId: batch.batchId,
              sourceKey: batch.sourceKey,
              reportIds: reports.map((event) => event.reportId),
              count: reports.length,
              reportTypes: reports.map((event) => event.reportType),
              oldestFirstQueuedAt: Math.min(...reports.map((event) => event.firstQueuedAt ?? event.readyAt)),
              readyReason: batch.selectionReason === 'oq' || batch.selectionReason === 'continuation' || batch.selectionReason === 'aged_idle'
                ? batch.selectionReason : batch.deadlineReason === 'cap' || batch.deadlineReason === 'quiet' ? batch.deadlineReason : 'unknown',
              deadlineReason: batch.deadlineReason ?? 'unknown',
              eligibility: batch.eligibility ?? 'unknown',
              selectionReason: batch.selectionReason ?? 'unknown',
              usedContinuation: batch.usedContinuation,
            });
          });
        }, false);
      } catch (error) {
        // Once the manifest reached disk, an uncertain lock release must not
        // unfreeze it locally. Restart can replay the durable batch unchanged.
        if (committed && !durable) options.dispatchQueue.rollbackBatchCommit(batch);
        throw error;
      }
    },
    async recordRetry(events, retryReadyAt) {
      const batch = capturedRetryBatches.get(events);
      const reports = events.filter(
        (event): event is Extract<OperatorDispatchEvent, { type: 'report' }> =>
          event.type === 'report' && event.reportId !== undefined,
      );
      if (reports.length === 0 && !batch) return;
      await withStateLock(async () => {
        const reportsById = new Map(
          context.state.pendingReports.map((report) => [report.reportId, report]),
        );
        if (batch) {
          // The lock and disk refresh both awaited. Validate *before* updating
          // any report, using the commit-time control identity, not live IDs.
          assertConductorDispatchValue(batch);
          assertCapturedBatch(batch);
          const committed = committedBatches.get(batch)!;
          const stored = committed.reportIds.flatMap((id, i) => {
            if (id === undefined) return [];
            const report = reportsById.get(id);
            if (!report || report.conductorAgentId !== committed.conductorIds[i] ||
                report.reportType !== committed.reportTypes[i] || report.frozenBatchId !== committed.frozenIds[i] ||
                report.frozenPayload !== committed.frozenPayloads[i]) {
              throw new Error('Committed watch report or frozen identity changed; inspect before retry.');
            }
            return [report];
          });
          for (const report of stored) report.retryReadyAt = retryReadyAt;
        } else {
          for (const event of reports) {
            const stored = reportsById.get(event.reportId!);
            if (stored) stored.retryReadyAt = retryReadyAt;
          }
        }
        await persist();
        if (batch) {
          // Refresh other arrivals only after the protected write. A shared
          // value may also have changed while persist awaited.
          assertConductorDispatchValue(batch);
          assertCapturedBatch(batch);
          context.syncPendingReportsToQueue();
        }
      }, !batch);
    },
  };
}
