import type { ConductorToolSet } from '../conductor/conductor-tool.js';
import type { ConductorInbox } from '../runtime/conductor-inbox.js';
import type { PermissionPipeline } from './permission-pipeline.js';
import type { PendingPermission } from './pending-permission.js';
import { selectPermissionDecision } from './permission-broker.js';

export interface ResolvePermissionToolOptions {
  pipeline: PermissionPipeline;
  inbox: ConductorInbox;
  onResolved?: (input: {
    entry: PendingPermission;
    decision: 'allow' | 'deny' | 'select' | 'cancelled';
    approved?: boolean;
    optionId?: string;
    reason?: string;
  }) => void;
}

export function createResolvePermissionTool(
  options: ResolvePermissionToolOptions,
): ConductorToolSet {
  return {
    resolve_permission: {
      name: 'resolve_permission',
      description:
        'Resolve a pending worker permission request. Use select with an advertised optionId to choose its name, or cancelled to cancel. Allow/deny only work when unambiguous. When the operator already answered in chat, use answer_open_question first.',
      inputSchema: {
        type: 'object',
        properties: {
          requestId: {
            type: 'string',
            description: 'Pending permission id from the session state',
          },
          decision: {
            type: 'string',
            enum: ['allow', 'deny', 'select', 'cancelled'],
            description: 'Select by optionId, allow or deny when unambiguous, or cancel',
          },
          optionId: {
            type: 'string',
            description: 'Exact advertised optionId; required for select',
          },
          reason: {
            type: 'string',
            description: 'Optional rationale recorded for the session',
          },
        },
        required: ['requestId', 'decision'],
      },
      async execute(args) {
        const requestId = String(args.requestId ?? '').trim();
        if (!requestId) {
          throw new Error('resolve_permission requires requestId');
        }

        const decision = String(args.decision ?? '').trim().toLowerCase();
        if (decision !== 'allow' && decision !== 'deny' && decision !== 'select' && decision !== 'cancelled') {
          throw new Error('resolve_permission decision must be allow, deny, select or cancelled');
        }
        if (decision === 'select' && (typeof args.optionId !== 'string' || !args.optionId.trim())) {
          throw new Error('resolve_permission select requires optionId');
        }
        if (decision !== 'select' && args.optionId !== undefined) {
          throw new Error('optionId is only valid with select');
        }
        const reason = args.reason ? String(args.reason) : undefined;
        const entry = options.pipeline.resolveAndFulfill(
          options.inbox,
          requestId,
          decision === 'select' ? { optionId: args.optionId as string } :
            decision === 'cancelled' ? 'cancelled' : decision === 'allow',
        );
        const inferred = decision === 'allow' || decision === 'deny'
          ? selectPermissionDecision(entry.request, decision) : undefined;
        const optionId = decision === 'select' ? args.optionId :
          inferred?.outcome.outcome === 'selected' ? inferred.outcome.optionId : undefined;
        const selected = entry.request.options?.find((option) => option.optionId === optionId);
        options.onResolved?.({ entry, decision, ...(decision === 'allow' || decision === 'deny' ? { approved: decision === 'allow' } : {}), ...(selected ? { optionId: selected.optionId } : {}), reason });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  requestId,
                  decision,
                  ...(selected ? { optionId: selected.optionId, name: selected.name } : {}),
                  workerId: entry.workerId,
                  toolName: entry.request.toolName,
                  ...(reason ? { reason } : {}),
                },
                null,
                2,
              ),
            },
          ],
          structuredContent: {
            requestId,
            decision,
            ...(selected ? { optionId: selected.optionId, name: selected.name } : {}),
            workerId: entry.workerId,
            toolName: entry.request.toolName,
            ...(reason ? { reason } : {}),
          },
        };
      },
    },
  };
}
