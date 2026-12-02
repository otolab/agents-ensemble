import { render } from 'ink';
import type {
  EnsembleConfig,
  OperatorInputBinding,
  OperatorInputBindingApi,
  OperatorInputSubmitOptions,
  SessionLogSink,
} from '@agents-ensemble/core';
import { hasConflictingOperatorInputSubmitOptions } from '@agents-ensemble/core';
import type { SessionLogEvent } from '@agents-ensemble/core';
import type { SessionDisplayBackend } from '../display/session-display-backend.js';
import { formatConductorActivityBody } from '../session-log-lines.js';
import { IssueSessionTui } from './issue-session-tui.js';
import { IssueSessionTuiStream } from './issue-session-tui-stream.js';
import { createTuiViewModel } from './tui-view-model.js';
import { createTuiTelemetrySink } from './create-tui-telemetry-sink.js';
import { trimBlankLinesOnly } from './operator-input-layout.js';
import { resolveTuiIssueLinkMode } from './format-operator-context.js';
import { resolveTuiLayoutMode } from './tui-layout-mode.js';
import {
  createTuiResizeController,
  TUI_RESIZE_SETTLE_MS,
} from './tui-terminal-size.js';
import { createTuiResizeRecovery } from './tui-resize-recovery.js';
import { resolveInitialOperatorMessage } from '../operator-message.js';
import {
  executeRecoveryInboxCommand,
  type OperatorRecoveryInspection,
} from '../operator-recovery-command.js';

const PERFORMANCE_ENTRY_CLEAR_INTERVAL_MS = 30_000;

export interface CreateIssueSessionTuiHostOptions {
  config?: EnsembleConfig;
  env?: NodeJS.ProcessEnv;
  initialOperatorMessage?: string;
  verbose?: boolean;
}

export interface IssueSessionTuiHost {
  displayBackend: SessionDisplayBackend;
  telemetrySink: SessionLogSink;
  bindOperatorInput: OperatorInputBinding;
  notifyReprompt: () => void;
  dispose: () => void;
}

function createInkDisplayBackend(
  viewModel: ReturnType<typeof createTuiViewModel>,
): SessionDisplayBackend {
  return {
    render(state, _previousState, event: SessionLogEvent) {
      viewModel.setDisplayState(state);

      if (event.type === 'operator.dispatched') {
        viewModel.appendActivityLog('operator', event.text);
      }

      const conductorBody = formatConductorActivityBody(event);
      if (conductorBody) {
        viewModel.appendActivityLogSeparator();
        viewModel.appendActivityLog('conductor', conductorBody);
        viewModel.appendActivityLogSeparator();
      }
    },
  };
}

function createBindTuiOperatorInput(
  viewModel: ReturnType<typeof createTuiViewModel>,
  onSubmitRef: {
    current: ((text: string, options?: OperatorInputSubmitOptions) => void) | undefined;
  },
  apiRef: { current: OperatorInputBindingApi | undefined },
  setRecoveryInspection: (
    inspection: OperatorRecoveryInspection | undefined,
  ) => void,
  hideRecoveryInspection: () => void,
  initialOperatorMessage?: string,
): OperatorInputBinding {
  return (api: OperatorInputBindingApi) => {
    const operatorMessage = resolveInitialOperatorMessage(initialOperatorMessage);
    if (!process.stdin.isTTY) {
      if (operatorMessage) {
        const recoveryCommand = executeRecoveryInboxCommand(api, operatorMessage, {
          canDisplaySensitiveContent: false,
        });
        if (recoveryCommand.handled) {
          if (recoveryCommand.inspection) {
            process.stderr.write(
              `\n${recoveryCommand.inspection.title}\n${recoveryCommand.inspection.text}\n\n`,
            );
          }
        } else {
          api.submit(operatorMessage);
        }
      }
      return () => {};
    }

    apiRef.current = api;
    onSubmitRef.current = (text: string, options?: OperatorInputSubmitOptions) => {
      const trimmed = trimBlankLinesOnly(text);
      if (trimmed) {
        const conflicting = hasConflictingOperatorInputSubmitOptions(options);
        const targeted =
          options !== undefined &&
          typeof options.targetOpenQuestionId === 'string';
        if (!targeted && !conflicting) {
          const recoveryCommand = executeRecoveryInboxCommand(api, trimmed, {
            canDisplaySensitiveContent:
              process.stdin.isTTY === true &&
              process.stdout.isTTY === true &&
              process.stderr.isTTY === true,
          });
          if (recoveryCommand.handled) {
            setRecoveryInspection(recoveryCommand.inspection);
            return;
          }
        }
        // 曖昧な option は recovery 処理をせず core へ渡し、binding 側で拒否させる。
        if (!conflicting) {
          hideRecoveryInspection();
        }
        api.submit(trimmed, options);
      }
    };

    viewModel.setOperatorContext(api.getContext());

    // Dispatch the initial message once, but keep the normal TTY binding alive
    // so post-loop input (including /close and /exit) still reaches the session.
    if (operatorMessage) {
      const recoveryCommand = executeRecoveryInboxCommand(api, operatorMessage, {
        canDisplaySensitiveContent:
          process.stdin.isTTY === true &&
          process.stdout.isTTY === true &&
          process.stderr.isTTY === true,
      });
      if (recoveryCommand.handled) {
        setRecoveryInspection(recoveryCommand.inspection);
      } else {
        api.submit(operatorMessage);
      }
    }

    return () => {
      if (apiRef.current === api) {
        apiRef.current = undefined;
        onSubmitRef.current = undefined;
        hideRecoveryInspection();
        viewModel.setOperatorContext(undefined);
      }
    };
  };
}

/** TTY 向け Ink TUI を起動し、表示 backend とオペレータ入力 binding を返す。 */
export function createIssueSessionTuiHost(
  issueUrl?: string,
  options: CreateIssueSessionTuiHostOptions = {},
): IssueSessionTuiHost {
  const env = options.env ?? process.env;
  const layoutMode = resolveTuiLayoutMode({
    env,
    config: options.config,
    isTty: process.stdin.isTTY === true,
  });
  const viewModel = createTuiViewModel({
    // Ink's Static requires an append-only item array. Pane mode keeps the
    // existing bounded in-memory window; stream mode retains the scrollback.
    activityLogWindowSize: layoutMode === 'stream' ? null : undefined,
  });
  let recoveryInspectionTimer: ReturnType<typeof setTimeout> | undefined;
  let activeRecoveryInspection: OperatorRecoveryInspection | undefined;
  const setRecoveryInspection = (
    inspection: OperatorRecoveryInspection | undefined,
  ) => {
    if (recoveryInspectionTimer !== undefined) {
      clearTimeout(recoveryInspectionTimer);
      recoveryInspectionTimer = undefined;
    }
    activeRecoveryInspection = inspection;
    viewModel.setRecoveryInspection(inspection);
    if (inspection?.sensitive && inspection.expiresAt !== undefined) {
      recoveryInspectionTimer = setTimeout(() => {
        recoveryInspectionTimer = undefined;
        if (activeRecoveryInspection === inspection) {
          activeRecoveryInspection = undefined;
          viewModel.setRecoveryInspection(undefined);
        }
      }, Math.max(0, inspection.expiresAt - Date.now()));
      recoveryInspectionTimer.unref?.();
    }
  };
  const hideRecoveryInspection = () => setRecoveryInspection(undefined);
  const inkRef: { current: ReturnType<typeof render> | undefined } = {
    current: undefined,
  };
  const recoveryRef: {
    current: ReturnType<typeof createTuiResizeRecovery> | undefined;
  } = {
    current: undefined,
  };
  const resizeController = createTuiResizeController(
    process.stdout,
    TUI_RESIZE_SETTLE_MS,
    (event) => {
      recoveryRef.current?.recover(event);
    },
  );
  const resizeRecovery = createTuiResizeRecovery({
    enabled: layoutMode === 'stream',
    clearInk: () => {
      inkRef.current?.clear?.();
    },
    write: (data) => {
      resizeController.stdout.write(data);
    },
    requestActivityLogReplay: () => {
      viewModel.requestActivityLogReplay();
    },
  });
  recoveryRef.current = resizeRecovery;
  const onSubmitRef: {
    current: ((text: string, options?: OperatorInputSubmitOptions) => void) | undefined;
  } = {
    current: undefined,
  };
  const apiRef: { current: OperatorInputBindingApi | undefined } = {
    current: undefined,
  };

  const commonProps = {
    viewModel,
    issueUrl,
    issueLinkMode: resolveTuiIssueLinkMode({ env, config: options.config }),
    terminalSizeStore: resizeController.terminalSize,
    onSubmit: (text: string, options?: OperatorInputSubmitOptions) => {
      onSubmitRef.current?.(text, options);
    },
    onRecoveryInspectionDismiss: hideRecoveryInspection,
  };
  const ink = render(
    layoutMode === 'stream' ? (
      <IssueSessionTuiStream {...commonProps} />
    ) : (
      <IssueSessionTui {...commonProps} />
    ),
    {
      alternateScreen: false,
      stdout: resizeController.stdout,
    },
  );
  inkRef.current = ink;

  const inkDisplayBackend = createInkDisplayBackend(viewModel);
  const bindOperatorInput = createBindTuiOperatorInput(
    viewModel,
    onSubmitRef,
    apiRef,
    setRecoveryInspection,
    hideRecoveryInspection,
    options.initialOperatorMessage,
  );
  const telemetrySink = createTuiTelemetrySink(viewModel, {
    verbose: options.verbose,
  });
  // Ink/React can add User Timing entries during frequent redraws. Keep the
  // process-wide buffer bounded for the lifetime shared by pane and stream.
  const performanceEntryClearInterval = setInterval(() => {
    try {
      performance.clearMeasures();
    } catch {
      // Performance cleanup must not interrupt TUI rendering.
    }
    try {
      performance.clearMarks();
    } catch {
      // Attempt to clear marks even if clearing measures failed.
    }
  }, PERFORMANCE_ENTRY_CLEAR_INTERVAL_MS);

  return {
    displayBackend: {
      render(state, previousState, event) {
        inkDisplayBackend.render(state, previousState, event);
        if (apiRef.current) {
          viewModel.setOperatorContext(apiRef.current.getContext());
        }
      },
    },
    telemetrySink,
    bindOperatorInput,
    notifyReprompt: () => {
      if (apiRef.current) {
        viewModel.setOperatorContext(apiRef.current.getContext());
      }
    },
    dispose: () => {
      hideRecoveryInspection();
      onSubmitRef.current = undefined;
      apiRef.current = undefined;
      clearInterval(performanceEntryClearInterval);
      resizeRecovery.dispose();
      ink.unmount();
      inkRef.current = undefined;
      resizeController.dispose();
    },
  };
}
