import Ensemble.Flow.Core

/-! # 旧 Flow の replay・観測条件。ADR 0098 / 0099 の新経路に旧禁止を課さない。 -/

namespace Ensemble.Flow

open Ensemble.Vocabulary Ensemble.Shared.BatchLedger

/--
operator input member 一つに対する event 単位の射影。batch result は既存の
`.sendResult`、restart recovery は `.restartRecoveryDispatch`、明示再送は
`.operatorResend` に写す。初回 send-start の観測は対象 ID のみに絞る。
trace 全体の transition と到達例は `BatchRecovery.lean` の
`BatchInputReplayStep` が定める。worker member は input 射影に含めない。
-/
def BatchInputReplayProjection (record : BatchRecord) (member : BatchMember)
    (event : Event) (obs : List Observation) : Option (Event × List Observation) :=
  if member.kind = .operatorInput ∧ member ∈ record.members then
    match event with
    | .batchSendStarted batch members _ =>
        if batch = record.id ∧ members = record.members then
          some (event, obs.filter fun observation =>
            match observation with
            | .dispatched id _ => id = member.id
            | _ => False)
        else none
    | .batchSendResult batch attempt result =>
        if batch = record.id then some (.sendResult attempt result, [])
        else none
    | .batchRecoverySendStarted batch _ attempt _ =>
        if batch = record.id then
          some (.restartRecoveryDispatch member.id attempt,
            [.dispatched member.id attempt])
        else none
    | .batchOperatorResendStarted batch _ attempt =>
        if batch = record.id then
          some (.operatorResend member.id attempt,
            [.dispatched member.id attempt])
        else none
    | _ => none
  else none

/-- process restart recovery が source にできる unknown attempt。operator resend 後は除く。 -/
def LastUnknownBatchAttemptNotOperatorResend
    (record : BatchRecord) (attempt : AttemptId) : Prop :=
  ∃ priorAttempts origin, origin ≠ .operatorResend ∧
    record.attempts = priorAttempts ++
      [{ attempt := attempt, origin := origin, result := some .unknown }]

/--
【旧契約】dispatched 節は旧経路に限定され、ADR 0098 / 0099 の reconnect・interrupt の
再 dispatch を含まない。命題全体を新しい trace の照合基準として課さない。この制約は、
accepted・discarded・requeued 等の全節が新判断と衝突するという意味ではない。

状態と観測を両方向に対応させる。新しい ID の出現は受理観測を要し、保留からの
状態変更は dispatch または破棄を要する。dispatch 済み watch report の再投入だけを
明示的な requeue 観測で許す。operator input の再 dispatch は、通常は pending item から
行う。結果不明後の例外は process 再開時の `.restartRecoveryDispatch`、または3回上限後に
operator が選ぶ `.operatorResend` event として、同じ ID の dispatch observation を出す。
明示 resend の失敗確定後も operator が再送を選んだ場合は `.operatorResend` を使う。
NoAutomaticInputReplay は通常の failed result 後の再 dispatch を禁じ、明示 resend の失敗後は
後続の同一 ID dispatch を operator resend に限る。成功済み attempt では ack のみを retry し、
再投入しない。batch recovery では dispatch 済みの非 operator item も同じ kind のまま
再 dispatch できるが、全 member の一対一 coverage は `BatchRecoveryObservationConsistent`
で別に検査する。各観測は同じ遷移の状態変化に対応する。ID の永続性、電源断後の保持、
配信成功は保証しない。
-/
def ObservationConsistent (step : Transition) : Prop :=
  ∀ s e obs t, step s e obs t →
    (∀ id kind, .accepted id kind ∈ obs ↔ s.items id = none ∧ t.items id = some ⟨kind, .pending⟩) ∧
    (∀ id attempt, .dispatched id attempt ∈ obs →
      (∃ kind, Pending s id kind ∧ t.items id = some ⟨kind, .dispatched⟩ ∧
        t.lastAttempt id = some attempt ∧ ¬ s.completed attempt) ∨
      ((e = .restartRecoveryDispatch id attempt ∨ e = .operatorResend id attempt) ∧
        s.items id = some ⟨.operatorInput, .dispatched⟩ ∧
        t.items id = some ⟨.operatorInput, .dispatched⟩ ∧
        (∃ previous, s.lastAttempt id = some previous ∧ ¬ s.completed previous) ∧
        t.lastAttempt id = some attempt ∧ ¬ s.completed attempt) ∨
      (∃ kind batch source envelope record,
        e = .batchRecoverySendStarted batch source attempt envelope ∧
        s.batchHistory batch = some record ∧ record.id = batch ∧
        LastUnknownBatchAttempt record source ∧
        ⟨id, kind⟩ ∈ record.members ∧
        s.items id = some ⟨kind, .dispatched⟩ ∧
        t.items id = some ⟨kind, .dispatched⟩ ∧
        t.lastAttempt id = some attempt ∧ ¬ s.completed attempt) ∨
      (∃ batch source record,
        e = .batchOperatorResendStarted batch source attempt ∧
        s.batchHistory batch = some record ∧ record.id = batch ∧
        (LastUnknownBatchAttempt record source ∨
          LastFailedOperatorResendBatchAttempt record source) ∧
        ∃ kind, ⟨id, kind⟩ ∈ record.members ∧
          s.items id = some ⟨kind, .dispatched⟩ ∧
          t.items id = some ⟨kind, .dispatched⟩ ∧
          t.lastAttempt id = some attempt ∧ ¬ s.completed attempt)) ∧
    (∀ id, .discarded id ∈ obs ↔ ∃ kind, Pending s id kind ∧ t.items id = some ⟨kind, .discarded⟩) ∧
    (∀ id, .requeued id ∈ obs ↔ s.items id = some ⟨.watchReport, .dispatched⟩ ∧
      t.items id = some ⟨.watchReport, .pending⟩) ∧
    (∀ id, .requeued id ∈ obs → ∃ attempt result, e = .sendResult attempt result ∧
      result ≠ .completed ∧ s.lastAttempt id = some attempt ∧ ¬ s.completed attempt) ∧
    (∀ attempt, t.completed attempt ↔
      s.completed attempt ∨ e = .sendResult attempt .completed ∨
        ∃ batch, e = .batchSendResult batch attempt .completed) ∧
    (∀ id, s.lastAttempt id = t.lastAttempt id ∨
      (∃ attempt, .dispatched id attempt ∈ obs ∧ t.lastAttempt id = some attempt)) ∧
    (∀ id, (s.items id = none ∧ t.items id = none) ∨
      (∃ kind, s.items id = none ∧ t.items id = some ⟨kind, .pending⟩ ∧ .accepted id kind ∈ obs) ∨
      (∃ item, s.items id = some item ∧ t.items id = some item) ∨
      (∃ kind attempt, Pending s id kind ∧ t.items id = some ⟨kind, .dispatched⟩ ∧
        .dispatched id attempt ∈ obs) ∨
      (∃ kind, Pending s id kind ∧ t.items id = some ⟨kind, .discarded⟩ ∧ .discarded id ∈ obs) ∨
      (s.items id = some ⟨.watchReport, .dispatched⟩ ∧
        t.items id = some ⟨.watchReport, .pending⟩ ∧ .requeued id ∈ obs))

/--
【旧契約】recovery source は unknown に限定される。ADR 0098 / 0099 の reconnect・interrupt
経路にはそのまま適用しない。全 member の coverage は引き続き重要だが、新 view との接続は未証明。

batch recovery event の観測と状態変更が、初回に記録した全 member に一対一で対応する。
observation list の順序は問わないが、`List.Perm` により欠落・追加・重複・ID 差し替えを許さない。
request envelope の process restart notice は member coverage の外に置く。有限 prefix は
この一段の recovery 遷移ではなく、完了扱いにしない。
-/
def BatchRecoveryObservationConsistent (step : Transition) : Prop :=
  ∀ s t batch source attempt envelope obs,
    step s (.batchRecoverySendStarted batch source attempt envelope) obs t →
      ∃ record, s.batchHistory batch = some record ∧ record.id = batch ∧
        LastUnknownBatchAttempt record source ∧
        obs.Perm (BatchMemberObservations record.members attempt) ∧
        (∀ member, member ∈ record.members →
          s.items member.id = some ⟨member.kind, .dispatched⟩ ∧
          t.items member.id = some ⟨member.kind, .dispatched⟩ ∧
          t.lastAttempt member.id = some attempt)

/-- 指定 ID の dispatch は restart recovery または operator の明示 resend として記録される。 -/
def ExplicitUnknownReplayDispatchOnly (trace : List (Event × List Observation)) (id : EventId) : Prop :=
  ∀ entry, entry ∈ trace →
    ∀ attempt, .dispatched id attempt ∈ entry.2 →
      entry.1 = .restartRecoveryDispatch id attempt ∨ entry.1 = .operatorResend id attempt

/-- 明示 resend の失敗確定後、同じ ID の再 dispatch は operator resend event に限る。 -/
def ExplicitOperatorResendDispatchOnly (trace : List (Event × List Observation)) (id : EventId) : Prop :=
  ∀ entry, entry ∈ trace →
    ∀ attempt, .dispatched id attempt ∈ entry.2 →
      entry.1 = .operatorResend id attempt

/-- 該当 attempt が operator の明示 resend として開始されたことを履歴で確認する。 -/
def OperatorResendDispatchRecorded
    (trace : List (Event × List Observation)) (id : EventId) (attempt : AttemptId) : Prop :=
  ∃ entry, entry ∈ trace ∧ entry.1 = .operatorResend id attempt ∧
    .dispatched id attempt ∈ entry.2

/--
【旧契約・#1117 の照合基準ではない】この性質は ADR 0098 / 0099 の reconnect / interrupt
再 dispatch を含まない。新旧の対象範囲は Flow/README.md の対応表を参照し、同一 trace に
この禁止を新規則と同時に課さない。以下は旧 relation に対する定義の説明である。
通常の send の失敗確定後は同じ ID で再 dispatch しない。結果不明なら process 再開後の
`.restartRecoveryDispatch` event、または3回上限後に operator が選ぶ `.operatorResend`
event で同じ ID の復旧再送を許す。明示 resend 自体が失敗確定した場合は batch を保持し、
再送は自動化せず、環境を整えた operator が再び明示選択する `.operatorResend` に限る。
failure と unknown の分類・環境準備や operator 操作の実装、再送自体は保証しない。
event tag が表す restart / operator 操作の前提も検証せず、batch identity・send 回数上限・
永続化はモデル化しない。
別 ID の再入力、watch report の retry、受信側の副作用重複は対象外。
観測の完全性と復旧 dispatch の状態対応は `ObservationConsistent` が担う。
-/
def NoAutomaticInputReplay (initial : State → Prop) (step : Transition) : Prop :=
  ∀ start before s t u attempt result id obs after,
    initial start → Run step start before s →
    Observed before (.accepted id .operatorInput) → Observed before (.dispatched id attempt) →
    result ≠ .completed → step s (.sendResult attempt result) obs t → Run step t after u →
    (∀ next, .dispatched id next ∉ obs) ∧
    (result = .failed →
      (OperatorResendDispatchRecorded before id attempt →
        ExplicitOperatorResendDispatchOnly after id) ∧
      (¬ OperatorResendDispatchRecorded before id attempt → ¬ Dispatched after id)) ∧
    (result = .unknown → ExplicitUnknownReplayDispatchOnly after id)

end Ensemble.Flow
