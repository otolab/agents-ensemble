/-! # 自動 send の budget と inbox 停止の上部条件

ADR 0088 / 0091 に基づく Issue workflow の**将来契約**であり、現行 runtime の durable inbox や
実装の適合を示さない。一つの logical batch に注目し、他の batch の停止理由も区別する抽象 view。
保存方式・marker・crash をまたぐ保持、再検査、ADR 0098 の reconnect reset は扱わない。
計上済み attempt に後から未呼び出しの根拠が得られる場合は、未決の再分類関係に渡す。
それを禁止したとも安全な回復を証明したとも扱わない。この境界を含む全履歴の保証には、
未決の関係について別途前提が要る。既存 Flow / #855、下部、runtime との接続は未検証である。
-/
namespace Ensemble.Flow.RetryBudget

/-- 停止理由。どれも通常の自動 send を止めるが、解除や明示操作の条件は異なる。 -/
inductive Reason where
  | budget | size | ack
  deriving DecidableEq, Repr

/-- それぞれの理由が属する logical batch。識別子の生成・保存は扱わない。 -/
structure Gate where
  batch : Nat
  reason : Reason
  deriving DecidableEq, Repr

/-- 呼び出し済み自動試行の結果区分。外部副作用や provider 受理の判定ではない。 -/
inductive Result where
  | completed | failed | unknown
  deriving DecidableEq, Repr

/--
一 batch に注目した意味上の view。`units` は自動 budget の計上であり、明示 invocation を含む
表示上の合計ではない。`charged` はこの view で既に計上した attempt の抽象名で、保存 marker ではない。
`retained` は対象 batch と全 item の保持、`notices` は通知の発出であり、受領を意味しない。
`budgetOptions` は budget 停止の案内に待機・明示 resend・明示 discard の選択肢を含むことを表す。
`resendPermitted` は他 gate・hold の既存の取扱いを満たすという抽象的な入力で、その判定はモデル外。
`ackRetryRequested` は ack 側の retry 要求であり、実行や成功ではない。
-/
structure View where
  batch : Nat
  units : Nat
  charged : List Nat
  gates : List Gate
  hold : Bool
  retained : Bool
  notices : List Gate
  budgetOptions : Bool
  resendPermitted : Bool
  selectionsUsed : List Nat
  ackRetryRequested : Bool
  deriving DecidableEq, Repr

/--
一段で区別する意味上の事象。`invoked` は実呼び出しの根拠、`uncertain` は開始の可能性と結果不明、
`preTransient` は未呼び出しの根拠を表す。`ackFailed` は成功確認後の ack 保存失敗を表す。
これらの入力の正しさ・取得は仮定である。
`ackCommitted` と `discardCommitted` はそれぞれ保存上の確定を表す。後者は operator の明示 discard による batch と全 item の破棄、
同一 producer item の再取込による復活防止の双方が確定した事実であり、方式や耐久性は指定しない。
`sizeResolved` は discard 以外の未規定の解決を表し、その実現や条件を決めない。
-/
inductive Event where
  | invoked (attempt : Nat) (result : Result)
  | uncertain (attempt : Nat)
  | preTransient (attempt : Nat)
  | sizeExceeded
  | resend (batch selection : Nat)
  | resendFailed | resendUnknown
  | ackFailed | ackCommitted (batch : Nat)
  | discardRequested (batch : Nat) | discardCommitted (batch : Nat)
  | sizeResolved (batch : Nat)
  | other
  deriving DecidableEq, Repr

/-- 上部が制約する一段の関係。具体的な実行主体や実装を指定しない。 -/
abbrev Transition := View → Event → View → Prop

/-- 対象 batch の理由を表す。 -/
def gate (s : View) (reason : Reason) : Gate := ⟨s.batch, reason⟩

/-- 計上済みの同一 attempt を再計上しない場合の units。 -/
def chargedUnits (s : View) (attempt : Nat) : Nat :=
  if s.charged.contains attempt then s.units else s.units + 1

/--
**規則1：保守的な計上**（将来契約）。初回を含む呼び出し済み自動試行は結果にかかわらず1単位とし、
開始された可能性があり結果不明の試行も1単位とする。同じ抽象 attempt は二重計上しない。
これは count が実 invocation 数、provider 受理数、または副作用数と一致する保証ではない。
事象・attempt identity の正しさ、計上の保存や crash 後の同一性は保証しない。
-/
def ConservativeCharge (s : View) (e : Event) (t : View) : Bool :=
  match e with
  | .invoked attempt _ | .uncertain attempt =>
      t.units == chargedUnits s attempt &&
        t.charged == (if s.charged.contains attempt then s.charged else attempt :: s.charged)
  | _ => true

/--
**規則2：根拠ある未呼び出しの除外**（将来契約）。未呼び出しが確認された一時的失敗は自動 budget に
含めない。通常分類では新たに計上しない。既計上の attempt に後から根拠が得られる場合も除外の意図は
同じだが、記録をどう整理するかは未決の再分類関係に委ねる。この述語は通常分類の一段を検査し、
既計上の境界には直接適用しない。曖昧な signal や retriable 分類だけではこの事象にできない。
根拠の真実性・取得、未決関係の成立や再試行の成功は保証しない。
-/
def ExcludeKnownPreCall (s : View) (e : Event) (t : View) : Bool :=
  match e with
  | .preTransient attempt =>
      t.units == s.units && !t.charged.contains attempt
  | _ => true

/--
**規則3：許容量を使い切った後**（将来契約）。正の閾値に達した計上後、対象 batch と全 item を保持し、
budget 停止と operator への案内を記録する。待機・明示 resend・明示 discard は既存の条件に従う。
ADR 0091 の目安は3単位である。閾値をパラメータにするのは抽象化であり、設定可能性を提案しない。
通知の受領、閾値未満の必須送信、回復期限、実 invocation 数の物理的上限は保証しない。
-/
def ExhaustionStops (limit : Nat) (s : View) (e : Event) (t : View) : Bool :=
  match e with
  | .invoked attempt _ | .uncertain attempt =>
      if !s.charged.contains attempt && 0 < limit && limit ≤ t.units then
        t.gates.contains (gate s .budget) && t.retained &&
          t.notices.contains (gate s .budget) && t.budgetOptions
      else true
  | _ => true

/--
**規則4：独立した停止理由**（将来契約）。停止理由が一つでもあれば通常の自動 send を開始しない。
対象 batch の units が閾値以上なら、停止理由の有無だけに頼らず自動 send を開始しない。
選択済み batch の size 超過は別の停止理由とし、未呼び出しとして budget を増やさず、元 batch と
全 item の保持・通知を求める。サイズ計算、再検査、他の conductor 動作の停止や通知受領は保証しない。
-/
def IndependentStops (limit : Nat) (s : View) (e : Event) (t : View) : Bool :=
  match e with
  | .invoked attempt _ =>
      0 < limit && s.units < limit && s.gates.isEmpty && !s.charged.contains attempt
  | .sizeExceeded =>
      t.units == s.units && t.charged == s.charged && t.retained &&
        t.gates.contains (gate s .size) && t.notices.contains (gate s .size)
  | _ => true

/--
**規則5：明示 resend の限定的な例外**（将来契約）。budget 停止の対象 batch だけが明示 resend の対象となり、
同じ選択による二度目の send を禁じる。選択履歴は他の事象で消えず、自動 budget・停止理由・hold は
明示 send 自体では回復・解除しない。失敗または結果不明なら対象を保持し budget 停止を維持する。
他 gate / hold の通過条件は既存契約に委ね、すべてを通過できるとはしない。高々1回の安全性は、
選択後に必ず送る保証ではない。明示 invocation の自動 budget への合算・表示は ADR 0091 で未決。
-/
def ExplicitResend (s : View) (e : Event) (t : View) : Bool :=
  match e with
  | .resend batch selection =>
      batch == s.batch && s.gates.contains (gate s .budget) && s.resendPermitted &&
        !s.selectionsUsed.contains selection && t.selectionsUsed == selection :: s.selectionsUsed &&
        t.units == s.units && t.charged == s.charged && t.gates == s.gates && t.hold == s.hold
  | .resendFailed | .resendUnknown =>
      t.selectionsUsed == s.selectionsUsed && t.retained &&
        t.gates.contains (gate s .budget)
  | _ => t.selectionsUsed == s.selectionsUsed

/-- この事象が対象 batch の停止理由を解除しうるか。size の別の解決方法は規定しない。 -/
def mayClear (e : Event) (g : Gate) : Bool :=
  match e with
  | .ackCommitted batch => batch == g.batch && (g.reason == .ack || g.reason == .budget)
  | .discardCommitted batch => batch == g.batch && (g.reason == .budget || g.reason == .size)
  | .sizeResolved batch => batch == g.batch && g.reason == .size
  | _ => false

/--
**規則6：解除の境界と非干渉**（将来契約）。成功後の ack が未確定の対象 batch は再送・破棄せず、ack 保存
失敗時は停止・通知を保ち ack 側 retry を要求する。ack 確定または明示 discard による解除は
対象 batch の該当理由に限る。discard 確定は batch・全 item の破棄と再取込防止の保存上の確定を
意味し、送達成功ではない。どの解除も他の理由・hold を消さない。size の別の出口は否定しない。
保存確定の実現、crash 耐久性、retry の実行・成功・期限は保証しない。
-/
def ResolutionIsolation (s : View) (e : Event) (t : View) : Bool :=
  let retainedGates := s.gates.all fun g => t.gates.contains g || mayClear e g
  let ackPending := s.gates.contains (gate s .ack)
  let focusStopped := ackPending || s.gates.contains (gate s .budget) ||
    s.gates.contains (gate s .size)
  let resolvesBatch := match e with
    | .ackCommitted batch | .discardCommitted batch => batch == s.batch
    | _ => false
  let batchRetained := !focusStopped || resolvesBatch || t.retained
  let ackRetryContinues := !ackPending ||
    (match e with | .ackCommitted batch => batch == s.batch | _ => false) || t.ackRetryRequested
  let ackProtected := match e with
    | .resend batch _ | .discardRequested batch | .discardCommitted batch =>
        batch != s.batch || !ackPending
    | _ => true
  let eventConditions := match e with
    | .ackFailed =>
        t.gates.contains (gate s .ack) && t.retained &&
          t.notices.contains (gate s .ack) && t.ackRetryRequested
    | .ackCommitted batch => batch == s.batch && ackPending && t.hold == s.hold
    | .discardCommitted batch => batch == s.batch && t.hold == s.hold
    | .sizeResolved batch => batch == s.batch && t.hold == s.hold
    | _ => true
  retainedGates && batchRetained && ackRetryContinues && ackProtected && eventConditions

/-- 既計上の attempt に、後から根拠ある未呼び出しの事実が得られた境界。 -/
def IsReclassification (s : View) (e : Event) : Bool :=
  match e with
  | .preTransient attempt => s.charged.contains attempt
  | _ => false

/--
通常分類の frame 条件。計上以外の通常事象は budget を変えない。特に `.other` は回復権限ではない。
既計上 attempt の再分類には適用しない。その記録の整理は別の関係に委ねる。
-/
def AccountingFrame (s : View) (e : Event) (t : View) : Bool :=
  match e with
  | .invoked _ _ | .uncertain _ => true
  | _ => t.units == s.units && t.charged == s.charged

/-- 六規則のうち、未決の再分類境界ではない一段に適用する条件。 -/
def NormalAllowed (limit : Nat) (s : View) (e : Event) (t : View) : Bool :=
  !IsReclassification s e && s.batch == t.batch && ConservativeCharge s e t &&
    ExcludeKnownPreCall s e t && AccountingFrame s e t && ExhaustionStops limit s e t &&
    IndependentStops limit s e t && ExplicitResend s e t && ResolutionIsolation s e t

/--
再分類境界に共通する非干渉だけを表す。対象 budget の units・計上記録・budget gate は固定しない。
他 batch と size / ack の gate・通知、hold、対象の保持、明示選択記録、ack retry 要求、他 gate / hold
の通過判断は変えない。対象 budget の返還・解除の正しさや、根拠の取得をこの条件だけで保証しない。
-/
def BoundaryFrame (s : View) (e : Event) (t : View) : Bool :=
  IsReclassification s e && s.batch == t.batch && s.hold == t.hold &&
    s.retained == t.retained && s.selectionsUsed == t.selectionsUsed &&
    s.ackRetryRequested == t.ackRetryRequested && s.resendPermitted == t.resendPermitted &&
    s.gates.filter (· != gate s .budget) == t.gates.filter (· != gate s .budget) &&
    s.notices.filter (· != gate s .budget) == t.notices.filter (· != gate s .budget)

/--
通常条件、または非干渉と未決の再分類関係を満たす一段。関係 `reclassification` が正しいか、
根拠ある未呼び出しの除外を支えられるかは別途の前提であり、この定義は証明しない。
-/
def Allowed (limit : Nat) (reclassification : Transition) (s : View) (e : Event) (t : View) : Prop :=
  NormalAllowed limit s e t = true ∨
    (BoundaryFrame s e t = true ∧ reclassification s e t)

/-- 再分類境界以外の全遷移が通常条件を満たすという前提。 -/
def NormalSafety (limit : Nat) (step : Transition) : Prop :=
  ∀ s e t, step s e t → IsReclassification s e = false → NormalAllowed limit s e t = true

/-- 再分類境界の全遷移が、独立した停止理由と状態を変えないという前提。 -/
def BoundaryIsolation (step : Transition) : Prop :=
  ∀ s e t, step s e t → IsReclassification s e = true → BoundaryFrame s e t = true

/-- 実際の再分類遷移が、未決の関係に従うという別途の前提。 -/
def ReclassificationAssumption (reclassification step : Transition) : Prop :=
  ∀ s e t, step s e t → IsReclassification s e = true → reclassification s e t

/--
通常条件と未決関係を含む条件付きの上部条件。関係の正しさ・実現、実装との対応や根拠ある
未呼び出しの全履歴での除外は、関係に必要な前提が別途確立されるまでは保証しない。
-/
def Safety (limit : Nat) (reclassification step : Transition) : Prop :=
  0 < limit ∧ ∀ s e t, step s e t → Allowed limit reclassification s e t

/-- 通常条件・非干渉・未決関係の各前提が揃った場合に限る、条件付きの全遷移保証。 -/
theorem safetyOfBoundary (limit : Nat) (reclassification step : Transition)
    (positive : 0 < limit) (normal : NormalSafety limit step)
    (isolated : BoundaryIsolation step)
    (boundary : ReclassificationAssumption reclassification step) :
    Safety limit reclassification step := by
  constructor
  · exact positive
  · intro s e t h
    cases hBoundary : IsReclassification s e with
    | false => exact Or.inl (normal s e t h hBoundary)
    | true => exact Or.inr ⟨isolated s e t h hBoundary, boundary s e t h hBoundary⟩

/-- 同じ view の列をつなぐ有限履歴。 -/
inductive Run (step : Transition) : View → List Event → View → Prop where
  | nil (s : View) : Run step s [] s
  | cons {s u t : View} {e : Event} {es : List Event} :
      step s e u → Run step u es t → Run step s (e :: es) t

end Ensemble.Flow.RetryBudget
