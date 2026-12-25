/-! # 共有スレッド：個別 Thread とシステム全体の外形

operator と assistant は独立した会話を持ち、話題ごとの共有 Thread を介して協働する。
個々の Thread は定義・履歴・archive を持つ。訂正は後続の書込みで行い、archive 中の
追記は理由付きで拒否する。reopen やここで扱わない操作を禁止しない。

Thread システムは対象を取り違えずに参照し、非 archive の一覧と全体の書込み順を示す。
general は普通の Thread の一つで、指定・常設・archive 禁止はシステム全体の規則である。
全体の書込み順から各 Thread の履歴を順序を変えずに取り出せる。`Entry` は時刻を含む
書込みの観測全体であり、本文だけを意味しない。同じ内容でも異なる時刻の記録を表せる。
同値の記録が繰り返されても履歴の位置は別である。順序は履歴位置で表し、時刻の単調性・
一意性や連番 ID は仮定しない。

`Untimed` とその保証は、時刻を忘れた三群の対象部分を比較するための外形である。
理想の `Interface` は時刻の観測も持つ。時刻を持たないモデルが `Untimed` を満たしても、
時刻付き外形を満たすことにはならない。実時計、時刻の供給／確定点は未接続である。
保存成否・停止／再開・既読・通知・reopen 等の既存の約束は別に残る。ここでは実保存、
配送、他 slice との合成、runtime 適合や下層による置換を保証しない。
-/
namespace OperatorAgent.Thread

/-- 追記拒否の理由。その他はこの関心事で区別しない結果を含む。 -/
inductive Result where
  | archived
  | other
  deriving DecidableEq, Repr

namespace Individual

/-- 個別 Thread の操作の区別。その他の操作を閉じない。 -/
inductive Operation where
  | append
  | archive
  | other
  deriving DecidableEq, Repr

/-- 個別 Thread について時刻を要求しない対象部分。具体状態や保存方式は定めない。 -/
structure Untimed where
  /-- 外から観測する状態。 -/
  State : Type
  /-- 書込みの観測全体。内容と同一視せず、具体表現は定めない。 -/
  Entry : Type
  /-- 話題の定義。 -/
  Definition : Type
  /-- 現在の定義。変更可能である。 -/
  definition : State → Definition
  /-- 現在の archive 状態。 -/
  archived : State → Prop
  /-- この Thread の書込みを順に並べた履歴。 -/
  history : State → List Entry
  /-- 操作とその結果を伴う一段。 -/
  step : State → Operation → Result → State → Prop
  /-- 外部に求める条件。実保存等との対応は未接続。 -/
  assumptions : Prop

/-- 個別 Thread の理想外形。書込みごとの時刻を観測できる。 -/
structure Interface extends Untimed where
  /-- 書込み時刻の抽象型。時計の性質は定めない。 -/
  Time : Type
  /-- 履歴に含まれる書込みの時刻。供給と確定の仕組みは未接続。 -/
  writtenAt : Entry → Time

/-- 個別履歴の前の書込みが同じ順序で残る。 -/
def AppendOnly (i : Untimed) (s t : i.State) : Prop :=
  ∃ suffix, i.history t = i.history s ++ suffix

/-- 個別 Thread の履歴と archive に関する保証。 -/
structure Guarantees (i : Untimed) : Prop where
  /-- 操作の種類によらず、履歴は追記専用である。 -/
  appendOnly : ∀ {s op result t}, i.step s op result t → AppendOnly i s t
  /-- archive 中の追記は履歴を変えず、理由を返す。 -/
  archivedRejects : ∀ {s result t}, i.step s .append result t → i.archived s →
    i.history t = i.history s ∧ result = .archived

/-- 個別 Thread の対象部分についての条件付き保証。 -/
def Satisfies (i : Untimed) : Prop := i.assumptions → Guarantees i

end Individual

/-- 一覧や検索で見える一つの普通の Thread。実装の子の構造ではない。 -/
structure ThreadView (Entry Definition : Type) where
  /-- 話題の定義。 -/
  definition : Definition
  /-- archive 状態。 -/
  archived : Prop
  /-- その Thread の書込みの順序付き履歴。 -/
  history : List Entry

/-- システム全体で区別する操作。その他の操作を閉じない。 -/
inductive Operation (ThreadId : Type) where
  | append (id : ThreadId)
  | archive (id : ThreadId)
  | other

/-- システム全体の時刻を要求しない対象部分。具体 View や子の実装に依存しない。 -/
structure Untimed where
  /-- 外から観測するシステムの状態。 -/
  State : Type
  /-- 対象を指定する参照。生成方式は定めない。 -/
  ThreadId : Type
  /-- 対象が同じ参照かを区別する。 -/
  idEq : DecidableEq ThreadId
  /-- 書込みの観測全体。内容と同一視しない。 -/
  Entry : Type
  /-- 話題の定義。 -/
  Definition : Type
  /-- 参照先の観測。一つの参照が同時に別々の Thread を指すことはない。 -/
  lookup : State → ThreadId → Option (ThreadView Entry Definition)
  /-- 通常の一覧に示す対象。表示順は定めない。 -/
  listed : State → List ThreadId
  /-- 全 Thread を通した書込みの順序。各書込みは対象の参照を伴う。 -/
  history : State → List (ThreadId × Entry)
  /-- 普通の Thread のうち、常設の受け皿として指定する参照。 -/
  general : ThreadId
  /-- 初期条件。具体表現や一覧の表示順は定めない。 -/
  initial : State → Prop
  /-- 操作とその結果を伴う一段。 -/
  step : State → Operation ThreadId → Result → State → Prop
  /-- 外部に求める条件。実保存等との対応は未接続。 -/
  assumptions : Prop

/-- システム全体の理想外形。個々の書込みの時刻も観測できる。 -/
structure Interface extends Untimed where
  /-- 書込み時刻の抽象型。時計の性質は定めない。 -/
  Time : Type
  /-- 履歴に含まれる書込みの時刻。供給と確定の仕組みは未接続。 -/
  writtenAt : Entry → Time

/-- 同じ中層状態をつなぐ、システムの有限履歴。 -/
inductive Run (i : Untimed) : i.State → List (Operation i.ThreadId × Result) → i.State → Prop where
  | nil (s : i.State) : Run i s [] s
  | cons {s u t : i.State} {op : Operation i.ThreadId} {result : Result}
      {ops : List (Operation i.ThreadId × Result)} :
      i.step s op result u → Run i u ops t → Run i s ((op, result) :: ops) t

/-- 全体履歴から対象の書込みだけを順序を変えずに取り出す。 -/
def threadHistory (i : Untimed) (s : i.State) (id : i.ThreadId) : List i.Entry :=
  letI : DecidableEq i.ThreadId := i.idEq
  (i.history s).filterMap (fun (target, entry) => if target = id then some entry else none)

/-- 一段の全体履歴の追記専用性。 -/
def AppendOnly (i : Untimed) (s t : i.State) : Prop :=
  ∃ suffix, i.history t = i.history s ++ suffix

/-- 指定された general が存在し、archive されていない。 -/
def PermanentGeneral (i : Untimed) (s : i.State) : Prop :=
  ∃ view, i.lookup s i.general = some view ∧ ¬ view.archived

/-- システム全体の履歴・一覧・general に関する保証。 -/
structure Guarantees (i : Untimed) : Prop where
  /-- 全操作の一段で、全体履歴の prefix を保つ。 -/
  appendOnly : ∀ {s op result t}, i.step s op result t → AppendOnly i s t
  /-- 対象の個別履歴は、全体履歴をその参照で射影したものに等しい。 -/
  historyAgrees : ∀ s id view, i.lookup s id = some view → view.history = threadHistory i s id
  /-- 一覧にある参照は、存在する非 archive の Thread を一意に指す。 -/
  listedIff : ∀ s id, id ∈ i.listed s ↔ ∃ view, i.lookup s id = some view ∧ ¬ view.archived
  /-- archive 中の対象への追記試行は全履歴を変えず、理由を返す。 -/
  archivedRejects : ∀ {s t id result view}, i.step s (.append id) result t →
    i.lookup s id = some view → view.archived → i.history t = i.history s ∧ result = .archived
  /-- general の archive 操作は遷移として成立しない。返却値は定めない。 -/
  noGeneralArchive : ∀ {s t result}, ¬ i.step s (.archive i.general) result t
  /-- 指定された初期状態からの任意の有限履歴で general は常設である。 -/
  generalAcrossRun : ∀ {s t ops}, i.initial s → Run i s ops t → PermanentGeneral i t

/-- システム全体の対象部分についての条件付き保証。 -/
def Satisfies (i : Untimed) : Prop := i.assumptions → Guarantees i

/-- 一段の prefix は対象 Thread の履歴にも順序を保って射影される。 -/
theorem threadHistoryPrefix (i : Untimed) (s t : i.State) (id : i.ThreadId)
    (h : AppendOnly i s t) :
    ∃ suffix, threadHistory i t id = threadHistory i s id ++ suffix := by
  obtain ⟨suffix, h⟩ := h
  letI : DecidableEq i.ThreadId := i.idEq
  refine ⟨suffix.filterMap (fun (target, entry) => if target = id then some entry else none), ?_⟩
  simp [threadHistory, h]

/-- 一段の prefix をつなぐと、有限履歴の前後でも全体履歴の prefix を保つ。 -/
theorem appendOnlyAcrossRun (i : Untimed) (g : Guarantees i)
    {s t : i.State} {ops : List (Operation i.ThreadId × Result)} (run : Run i s ops t) :
    AppendOnly i s t := by
  induction run with
  | nil => exact ⟨[], by simp⟩
  | @cons s u t op result ops one rest ih =>
    obtain ⟨first, hfirst⟩ := g.appendOnly one
    obtain ⟨last, hlast⟩ := ih
    exact ⟨first ++ last, by rw [hlast, hfirst, List.append_assoc]⟩

/-- 有限履歴の前後でも、対象 Thread の履歴は順序を保って残る。 -/
theorem threadHistoryAcrossRun (i : Untimed) (g : Guarantees i)
    {s t : i.State} {ops : List (Operation i.ThreadId × Result)} (run : Run i s ops t)
    (id : i.ThreadId) :
    ∃ suffix, threadHistory i t id = threadHistory i s id ++ suffix :=
  threadHistoryPrefix i s t id (appendOnlyAcrossRun i g run)

end OperatorAgent.Thread
