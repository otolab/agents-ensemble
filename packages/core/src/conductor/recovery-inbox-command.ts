import {
  CONDUCTOR_RECOVERY_INPUT_BYTE_LIMIT,
  CONDUCTOR_RECOVERY_SNAPSHOT_LIMIT,
  CONDUCTOR_RECOVERY_SNAPSHOT_TTL_MS,
  CONDUCTOR_RECOVERY_TOTAL_BYTE_LIMIT,
} from './conductor-recovery-inbox.js';
import type {
  ConductorRecoverySnapshot,
  ConductorRecoverySnapshotSummary,
} from './conductor-recovery-inbox.js';
import { escapeTerminalControlCharacters } from '../representation/escape-terminal-control-characters.js';
import { getUnsentAttentionInputTexts, listUnsentAttention } from './unsent-attention.js';
import type {
  CursorBootstrapAssumption,
  CursorBootstrapStatus,
} from './cursor-bootstrap-state.js';

export interface RecoveryInboxCommandApi {
  listRecoverySnapshots?: () => ConductorRecoverySnapshotSummary[];
  getRecoverySnapshot?: (
    recoveryId: string,
  ) => ConductorRecoverySnapshot | undefined;
  clearRecoverySnapshot?: (recoveryId: string) => boolean;
  continueAfterRecovery?: () => boolean;
  /** Atomically compare the current attempt and confirm only on a match. */
  continueAfterRecoveryForAttempt?: (expectedAttemptId: string) => boolean;
  recoveryAttentionAttemptId?: () => string | undefined;
  getCursorBootstrapStatus?: () => CursorBootstrapStatus;
  resolveCursorBootstrapUnknown?: (
    assumption: CursorBootstrapAssumption,
  ) => boolean;
}

export interface OperatorRecoveryInspection {
  title: string;
  text: string;
  recoveryId?: string;
  expiresAt?: number;
  sensitive?: boolean;
}

export interface RecoveryInboxCommandResult {
  handled: boolean;
  inspection?: OperatorRecoveryInspection;
}

export interface ExecuteRecoveryInboxCommandOptions {
  /** Sensitive input is returned only to an interactive local terminal. */
  canDisplaySensitiveContent?: boolean;
}

const RECOVERY_COMMAND_PATTERN = /^[\t ]*\/recovery(?=$|[\t ])([\s\S]*)$/iu;
const RECOVERY_SNAPSHOT_ID_PATTERN = /^conductor-recovery-\d+$/u;
const displayedAttempts = new WeakMap<RecoveryInboxCommandApi, string | null>();

/** Executes local-only recovery commands before text reaches a conductor. */
export function executeRecoveryInboxCommand(
  api: RecoveryInboxCommandApi | undefined,
  input: string,
  options: ExecuteRecoveryInboxCommandOptions = {},
): RecoveryInboxCommandResult {
  const match = RECOVERY_COMMAND_PATTERN.exec(input);
  if (!match) return { handled: false };

  const commandAndArgs = match[1]!.trim();
  const [command = 'list', recoveryId, ...extraArgs] =
    commandAndArgs.length === 0
      ? []
      : commandAndArgs.split(/[ \t]+/u);

  if (command === 'hide' && recoveryId === undefined) {
    return { handled: true };
  }

  if (command === 'list' && recoveryId === undefined) {
    const attemptId = api?.recoveryAttentionAttemptId?.();
    if (api) displayedAttempts.set(api, attemptId ?? null);
    return {
      handled: true,
      inspection: {
        title: 'Conductor recovery inbox',
        text: [formatRecoverySnapshotList(
          api?.listRecoverySnapshots?.(),
          attemptId,
          Boolean(api?.continueAfterRecoveryForAttempt),
        ), ...listUnsentAttention().map(entry =>
          `${entry.id} · attempt ${entry.attemptId} · ${entry.workflow} · 未送信 · 理由 ${entry.reason} · この process のメモリ (${entry.eventCount} 件)${entry.frozenBatchId ? ` · frozen batch ${entry.frozenBatchId}` : ''}。/recovery held-show ${entry.id} で入力を手動照合してください。参照は process 終了まで保持し、再送しません。restart では復元しません。`,
        )].join('\n'),
      },
    };
  }

  if (command === 'held-show' && recoveryId !== undefined && extraArgs.length === 0 && /^unsent-[0-9a-f-]{36}$/u.test(recoveryId)) {
    if (!options.canDisplaySensitiveContent) {
      return { handled: true, inspection: { title: 'Unsent attention', text: '内容を表示できるのはローカルの対話端末のみです。' } };
    }
    const inputs = getUnsentAttentionInputTexts(recoveryId);
    return { handled: true, inspection: { title: `Sensitive unsent input · ${recoveryId}`, sensitive: true,
      text: inputs === undefined ? 'この process に保持されていません。' : inputs.length === 0
        ? 'operator input はありません。通知された元の入力元または frozen batch を照合してください。'
        : inputs.map(text => escapeTerminalControlCharacters(text, { preserveNewlines: true })).join('\n\n---\n\n') } };
  }

  if (command === 'continue' && extraArgs.length === 0 && (recoveryId === undefined || /^\d+$/u.test(recoveryId))) {
    // Older bindings expose only the callback. They cannot identify an
    // attempt, so preserve their original no-argument contract without
    // pretending that attempt matching was performed.
    if (api && !api.continueAfterRecoveryForAttempt) {
      const legacyAllowed = !api.recoveryAttentionAttemptId && recoveryId === undefined;
      const continued = legacyAllowed && (api.continueAfterRecovery?.() ?? false);
      return {
        handled: true,
        inspection: {
          title: 'Conductor recovery',
          text: continued
            ? '確認を受け付けました。この binding は attempt ID を提供しないため、対象の照合は binding に委ねられます。失敗した入力は再送しません。'
            : '確認できませんでした。この binding は attempt ID の原子的な照合に対応していません。',
        },
      };
    }
    const attemptId = recoveryId ?? (api && displayedAttempts.has(api)
      ? displayedAttempts.get(api) ?? undefined
      : api?.recoveryAttentionAttemptId?.());
    const continued = attemptId !== undefined &&
      (api?.continueAfterRecoveryForAttempt?.(attemptId) ?? false);
    if (api && attemptId !== undefined) displayedAttempts.set(api, attemptId);
    return {
      handled: true,
      inspection: {
        title: 'Conductor recovery',
        text: continued
          ? `attempt ${attemptId ?? '不明'} の確認を受け付けました。失敗した入力は再送しません。/recovery list で次の確認待ちを確認できます。`
          : '対象の attempt は確認できません。状態が変わったか、送信・再接続中の可能性があります。/recovery list で再確認するか、/recovery continue <attemptId> で対象を明示してください。',
      },
    };
  }

  if (command === 'bootstrap') {
    const status = api?.getCursorBootstrapStatus?.();
    if (recoveryId === undefined && extraArgs.length === 0) {
      return {
        handled: true,
        inspection: {
          title: 'Cursor bootstrap',
          text: formatCursorBootstrapStatus(status),
        },
      };
    }

    const assumption =
      recoveryId === 'assume-complete' ||
      recoveryId === 'assume-incomplete'
        ? recoveryId
        : undefined;
    if (!assumption || extraArgs.length > 0) {
      return {
        handled: true,
        inspection: {
          title: 'Cursor bootstrap',
          text: [
            '使い方:',
            '  /recovery bootstrap',
            '  /recovery bootstrap assume-complete',
            '  /recovery bootstrap assume-incomplete',
            '',
            'この判断は、状態を記録していない旧 Cursor session でのみ必要です。',
          ].join('\n'),
        },
      };
    }

    if (!options.canDisplaySensitiveContent) {
      return {
        handled: true,
        inspection: {
          title: 'Cursor bootstrap',
          text:
            '旧 Cursor session の bootstrap 状態は対話 TTY でのみ選択できます。この実行環境では dispatch を開始しません。',
        },
      };
    }
    if (!status) {
      return {
        handled: true,
        inspection: {
          title: 'Cursor bootstrap',
          text: 'この session では旧 Cursor bootstrap の判断は必要ありません。',
        },
      };
    }
    if (status !== 'unknown') {
      return {
        handled: true,
        inspection: {
          title: 'Cursor bootstrap',
          text: formatCursorBootstrapStatus(status),
        },
      };
    }

    const accepted =
      api?.resolveCursorBootstrapUnknown?.(assumption) ?? false;
    return {
      handled: true,
      inspection: {
        title: 'Cursor bootstrap',
        text: accepted
          ? [
              `選択 ${assumption} を受け付けました。判断を SessionResumeStore に保存しています。`,
              '保存が完了するまで queue の dispatch は停止します。',
              assumption === 'assume-complete'
                ? '保存後は compiled prompt を再送しません。旧 session に文脈がなかった可能性は残ります。'
                : '保存後は失敗 input を replay せず、次に選ばれる新しい event に compiled prompt を添えます。',
            ].join(' ')
          : 'bootstrap 状態は unknown ではなくなりました。/recovery bootstrap で現在の状態を確認してください。',
      },
    };
  }

  if (
    (command === 'show' || command === 'clear') &&
    recoveryId !== undefined &&
    extraArgs.length === 0 &&
    RECOVERY_SNAPSHOT_ID_PATTERN.test(recoveryId)
  ) {
    if (command === 'clear') {
      const removed = api?.clearRecoverySnapshot?.(recoveryId) ?? false;
      return {
        handled: true,
        inspection: {
          title: 'Conductor recovery inbox',
          text: removed
            ? [
                `Snapshot ${recoveryId} を recovery inbox から削除しました。`,
                'メモリ上の完全消去は保証しません。',
              ].join(' ')
            : `Snapshot ${recoveryId} は見つかりません（期限切れ、削除済み、またはこの process で未作成）。`,
        },
      };
    }

    if (!options.canDisplaySensitiveContent) {
      return {
        handled: true,
        inspection: {
          title: 'Conductor recovery inbox',
          text: '本文は機密を含む可能性があるため、対話 TTY 上でのみ表示できます。この実行環境では本文を確認できません。',
        },
      };
    }

    const snapshot = api?.getRecoverySnapshot?.(recoveryId);
    return {
      handled: true,
      inspection: {
        title: `Sensitive recovery content · ${recoveryId}`,
        recoveryId,
        ...(snapshot
          ? { expiresAt: snapshot.expiresAt, sensitive: true }
          : {}),
        text: snapshot
          ? formatRecoverySnapshot(snapshot)
          : `Snapshot ${recoveryId} は見つかりません（期限切れ、削除済み、またはこの process で未作成）。`,
      },
    };
  }

  return {
    handled: true,
    inspection: {
      title: 'Conductor recovery inbox',
      text: [
        '使い方:',
        '  /recovery list',
        '  /recovery show <recoveryId>',
        '  /recovery held-show <unsentId>',
        '  /recovery clear <recoveryId>',
        '  /recovery continue [attemptId]',
        '  /recovery hide',
        '  /recovery bootstrap [assume-complete|assume-incomplete]',
        '',
        'continue は現在の send 結果を確認した後に使ってください。失敗した入力は自動再送されません。',
      ].join('\n'),
    },
  };
}

function formatCursorBootstrapStatus(
  status: CursorBootstrapStatus | undefined,
): string {
  switch (status) {
    case 'unknown':
      return [
        '旧 Cursor session の compiled prompt が provider に届いたか判定できません。dispatch は選択まで停止しています。',
        '/recovery bootstrap assume-complete は prompt を再送しませんが、文脈が欠けている可能性を残します。',
        '/recovery bootstrap assume-incomplete は次の新しい event に prompt を添えます。provider transcript に prompt が重複する可能性があります。',
        'どちらも失敗 input や旧 queue を復元・再送しません。',
      ].join('\n');
    case 'saving':
      return 'bootstrap の選択を SessionResumeStore に保存中です。完了するまで dispatch は停止しています。';
    case 'complete':
      return 'Cursor bootstrap は完了扱いとして記録されています。compiled prompt は追加送信しません。';
    case 'incomplete':
      return 'Cursor bootstrap の完了は未確認です。次に選ばれる新しい event に compiled prompt を添えて送ります。';
    default:
      return 'この session では旧 Cursor bootstrap の判断は必要ありません。';
  }
}

function formatRecoverySnapshotList(
  snapshots: ConductorRecoverySnapshotSummary[] | undefined,
  attentionAttemptId: string | undefined,
  canConfirmAttempt: boolean,
): string {
  const maxBytes = CONDUCTOR_RECOVERY_TOTAL_BYTE_LIMIT / 1_048_576;
  const ttlMinutes = CONDUCTOR_RECOVERY_SNAPSHOT_TTL_MS / 60_000;
  const heading = [
    `最大${CONDUCTOR_RECOVERY_SNAPSHOT_LIMIT}件・合計${maxBytes} MiB、各dispatch ${CONDUCTOR_RECOVERY_INPUT_BYTE_LIMIT / 1_048_576} MiBまでを${ttlMinutes}分保持します。`,
    '失敗内容はoperator-authored inputだけです。本文は表示せず、失敗後に古いsnapshotを自動削除しません。',
  ];
  const attentionNotice = attentionAttemptId
    ? canConfirmAttempt
      ? `attempt ${attentionAttemptId} の結果確認後に /recovery continue ${attentionAttemptId} を実行できます。`
      : `attempt ${attentionAttemptId} は確認待ちですが、この binding は attempt ID の原子的な照合に対応していません。`
    : undefined;

  if (!snapshots || snapshots.length === 0) {
    return [
      ...heading,
      '確認できる snapshot はありません。',
      ...(attentionNotice ? [attentionNotice] : []),
    ].join('\n');
  }

  return [
    ...heading,
    ...(attentionNotice ? [attentionNotice] : []),
    '容量が満杯の間は対象の入力をqueueに残してdispatchを待ちます。/recovery clear <id> またはTTL後に再開します。',
    '',
    ...snapshots.map((snapshot) =>
      [
        `${snapshot.recoveryId}${snapshot.recoveryId.endsWith(`-${attentionAttemptId ?? ''}`) ? ' · confirmation pending' : ''} · ${snapshot.workflow} · ${snapshot.backend}`,
        `  send #${snapshot.sendCount} · source: ${escapeTerminalControlCharacters(snapshot.sourceKey)}`,
        `  events: ${snapshot.eventTypes.map((eventType) => escapeTerminalControlCharacters(eventType)).join(', ')} · operator inputs: ${snapshot.inputCount}`,
        `  result: ${escapeTerminalControlCharacters(snapshot.status)} (${snapshot.failureClass}) · toolCallStarted: ${snapshot.toolCallStarted}`,
        `  automatic reconnect: ${formatAutomaticReconnect(snapshot.automaticReconnect)} · automatic retries: ${snapshot.automaticRetryAttempts}`,
        `  content: ${snapshot.contentBytes} UTF-8 bytes · expires: ${new Date(snapshot.expiresAt).toISOString()}`,
      ].join('\n'),
    ),
  ].join('\n');
}

function formatRecoverySnapshot(snapshot: ConductorRecoverySnapshot): string {
  const inputs = snapshot.inputTexts.map((text, index) =>
    [
      `### Operator input ${index + 1}/${snapshot.inputTexts.length}`,
      '',
      escapeTerminalControlCharacters(text, { preserveNewlines: true }),
    ].join('\n'),
  );
  return [
    '機密情報を含む可能性があります。画面共有・端末録画・出力 capture による漏えいは防げません。',
    'これは operator-authored input を確認するためのコピーです。compiled system prompt、worker result、raw error は含みません。この画面を開いても conductor への送信や失敗 input の再実行は起きません。',
    `${snapshot.workflow} · ${snapshot.backend} · send #${snapshot.sendCount} · source: ${escapeTerminalControlCharacters(snapshot.sourceKey)}`,
    `result: ${escapeTerminalControlCharacters(snapshot.status)} (${snapshot.failureClass}) · toolCallStarted: ${snapshot.toolCallStarted}`,
    `automatic reconnect: ${formatAutomaticReconnect(snapshot.automaticReconnect)} · automatic retries: ${snapshot.automaticRetryAttempts}`,
    `captured: ${new Date(snapshot.createdAt).toISOString()} · expires: ${new Date(snapshot.expiresAt).toISOString()}`,
    '',
    ...inputs,
    '',
    'toolCallStarted は tool 開始 callback を観測したかを示します。false でも副作用がなかった証拠にはなりません。',
    '元の入力をそのまま再入力すると、副作用が重なる可能性があります。状態を確認し、確認できた未完了分だけを新しい指示として入力してください。',
  ].join('\n');
}

function formatAutomaticReconnect(
  reconnect: ConductorRecoverySnapshotSummary['automaticReconnect'],
): string {
  if (!reconnect) return 'not attempted';
  return `${reconnect.reason} / ${reconnect.succeeded ? 'succeeded' : 'failed'}`;
}
