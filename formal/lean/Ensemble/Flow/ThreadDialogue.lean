/-! # operator-agent の構造とスレッドを介した対話の上部契約（草案）

#1187 の operator-agent 内の二段構えを、保存形式や通信方式を決めずに表す。operator と
assistant は各々独立した会話履歴を持つ LLM Agent(+harness) であり、共有スレッドは共通の
LLM 履歴ではなく各 Agent の外部媒体。operator はユーザー対話・スレッド操作を担い、assistant は
外部イベントとスレッド内容の入力・整理、記録と外部 conductor への送信を担う。operator の
書き込みから assistant 宛ての通知が生成される。conductor の内部状態や dispatch は対象外。
元スレッド・書き込みの author・送信 Agent・conductor 宛先・内容は区別して読む。inq-11 は
from・to・内容を区別する必要を示したが、各境界の具体的な識別や同一依頼の規則は未決。
受信イベントと送信先は抽象値で、受信元を識別せず、型によって外部性を保証しない。別 OS
process や session 復元方式は定めない。role 別の会話文脈・入力と判断の観測は、共有媒体の
この view に重ねる `ThreadDialogueAgents.lean` に置く。稼働中の operator の投稿単位の
既読と best effort の保存・再開を `ThreadDialogueRead.lean` に重ねる。
同期保存の成功・失敗・停止は既存の成功遷移を再利用する `ThreadDialogueSync.lean` に重ねる。
これらの slice の合成や実装の構成・接続は保証しない。

inq-1〜4・6、inq-9〜13 と inq-13 による inq-5 の変更を反映する。性質文面全体は人のレビューを待つ。assistant が内容・分割・統合・記録先を決める。
記録が必要なスレッドや内容・参照元の意味上の妥当性は、このモデルでは判定しない。general は
未分類の受け皿であるとともに複数イベントをまとめた話題にも使える。自動記録先の選択と
一回の `route` による追記試行は別の段であり、イベント全体の振り分け完了を意味しない。
受信・追記・通知の生成と受領・依頼・送信試行・結果不明・成功の観測は別であり、
最終的な進行や operator の返答は保証しない。
-/
namespace Ensemble.Flow.ThreadDialogue

/-- 判断と対話の主体、および受動的に整理・送信する主体。 -/
inductive Actor where
  | operator | assistant
  deriving DecidableEq, BEq, Repr

/--
一回の追記試行に関する assistant の判断。`general` は内容を一般話・未分類として
整理する判断であり、`other` はそれ以外の選択。イベント全体の固定的な分類ではない。
-/
inductive RouteIntent where
  | general | other
  deriving DecidableEq, BEq, Repr

/-- 一回の自動追記に向けた判断。意味上の適合性は判定しない。 -/
structure RouteChoice where
  intent : RouteIntent
  sources : List Nat
  id : Nat
  body : Nat
  deriving DecidableEq, BEq, Repr

/-- 特定の依頼とその送信先・内容。ID の生成や全体での一意性は仮定しない。 -/
structure Request where
  id : Nat
  target : Nat
  body : Nat
  deriving DecidableEq, BEq, ReflBEq, LawfulBEq, Repr

/-- スレッドの意味上の情報。定義の解釈や保存形式は対象外。 -/
structure Thread where
  id : Nat
  definition : Nat
  archived : Bool
  deriving DecidableEq, BEq, Repr

/-- 記録の内容。要約の正しさと訂正の意味はこの view では判定しない。 -/
inductive Content where
  | note (body : Nat)
  | request (request : Request)
  | unknown (origin : Option Nat) (request : Request)
  | report (sources : List Nat) (body : Nat)
  deriving DecidableEq, BEq, Repr

/-- 一つの追記。過去の記録を書き換えて訂正しない。 -/
structure Entry where
  thread : Nat
  author : Actor
  content : Content
  deriving DecidableEq, BEq, Repr

/-- 停止・再開をまたいで保持する意味上の状態。稼働中の既読は別 slice で扱う。 -/
structure Durable where
  threads : List Thread
  entries : List Entry
  readPositions : List (Nat × Nat)
  deriving DecidableEq, BEq, Repr

/-- process 内の観測と通知。成功の観測は実際に得られた根拠を外部から与える。 -/
structure Volatile where
  received : List Nat
  /-- 生成した通知の論理的な対応元。通知の本文や配送済みの証拠ではない。 -/
  notifications : List Entry
  /-- assistant が受け取った通知のスレッド。一時的な観測。 -/
  lastNotice : Option Nat
  /-- 受領した通知の論理的な対応元。通知単位の ID や本文ではない。 -/
  receivedNotices : List Entry
  /-- assistant が出所とともに観測した operator の書き込み。 -/
  receivedEntries : List Entry
  /-- 任意の元スレッドと送信内容。値の一致は試行の識別ではない。 -/
  attempts : List (Option Nat × Request)
  successes : List (Option Nat × Request)
  failures : List (Option Nat × Request)
  /-- 不明結果の記録と assistant に返す異常結果の一例。具体的な試行相関は #1193。 -/
  lastUnknown : Option (Option Nat × Request)
  lastPull : Option (Nat × List Entry)
  rejectedArchive : Option Nat
  /-- 追記を待つ一つの選択。実行層のキューや同時処理数を定めない。 -/
  selectedRoute : Option RouteChoice
  deriving DecidableEq, BEq, Repr

/-- 本体と一時状態。実際の保存・結果相関・再開後の復元は未接続。 -/
structure View where
  durable : Durable
  volatile : Volatile
  running : Bool
  deriving DecidableEq, BEq, Repr

/-- 空の一時状態。 -/
def emptyVolatile : Volatile := ⟨[], [], none, [], [], [], [], [], none, none, none, none⟩

/-- general の ID。実際の ID 形式を定めない。 -/
def general : Nat := 0

/-- 指定スレッドを探す。ID の生成や衝突防止は呼出側の別責務。 -/
def findThread (s : View) (id : Nat) : Option Thread :=
  s.durable.threads.find? (fun thread => thread.id == id)

/--
**general の常設**: 初期状態から general が存在し、アーカイブされていない。
最初の通信先と「その他」の受け皿を確保する。追記成功や通信の必達は保証しない。
-/
def PermanentGeneral (s : View) : Prop :=
  ∃ thread, findThread s general = some thread ∧ thread.archived = false

/--
この view の初期条件。general を一覧表現の先頭に置き、他のスレッドの有無は定めない。
先頭はモデル内の表現であり、保存形式や利用者向けの一覧順ではない。
-/
def InitialView (s : View) : Prop :=
  ∃ definition rest, s.durable.threads = ⟨general, definition, false⟩ :: rest

/-- 指定スレッドがアーカイブ済みである。 -/
def isArchived (s : View) (id : Nat) : Bool :=
  match findThread s id with
  | some thread => thread.archived
  | none => false

/-- アーカイブしていないスレッドだけを一覧する。 -/
def listed (s : View) : List Thread := s.durable.threads.filter (fun thread => !thread.archived)

/-- **一覧**: アーカイブ済みのスレッドは一覧に含まれない。保存済み内容は削除しない。 -/
def ArchiveHidden (s : View) : Prop := ∀ thread ∈ listed s, thread.archived = false

/-- 一件のスレッド情報を変える。既存の書き込みには触れない。 -/
def changeThread (s : View) (id : Nat) (f : Thread → Thread) : View :=
  { s with durable := { s.durable with
    threads := s.durable.threads.map (fun thread => if thread.id == id then f thread else thread) } }

/-- 追記し、operator の書き込みなら assistant 用の通知を発生させる。 -/
def appendEntry (s : View) (entry : Entry) : View :=
  { s with
    durable := { s.durable with entries := s.durable.entries ++ [entry] }
    volatile := { s.volatile with
      notifications := if entry.author == .operator then s.volatile.notifications ++ [entry]
                       else s.volatile.notifications
      rejectedArchive := none } }

/-- アーカイブへの追記を拒否し、その理由を呼出元に返す view。 -/
def rejectArchived (s : View) (id : Nat) : View :=
  { s with volatile := { s.volatile with rejectedArchive := some id } }

/--
意味上の操作。`send` は新しい LLM 呼び出しを表し、`autoReplayUnknown` は既存の不明試行を
harness が判断なしに送り直す試み。実際の事象の正しい分類・試行の相関は #1193 に未接続。
元スレッドは任意の追跡情報であり送信条件ではない。選択の sources は申告された参照元、
`route` の written は外部の書込結果。
-/
inductive Event where
  | create (actor : Actor) (id definition : Nat)
  | redefine (actor : Actor) (id definition : Nat)
  | archive (actor : Actor) (id : Nat)
  | append (actor : Actor) (id : Nat) (content : Content)
  | receive (event : Nat)
  | receiveNotice (entry : Entry)
  | receiveOperatorEntry (entry : Entry)
  | selectRoute (intent : RouteIntent) (sources : List Nat) (id body : Nat)
  | route (intent : RouteIntent) (sources : List Nat) (id body : Nat) (written : Bool)
  | pull (actor : Actor) (id : Nat)
  | recordPosition (id position : Nat)
  | dialogue (actor : Actor)
  | send (actor : Actor) (origin : Option Nat) (request : Request)
  | autoReplayUnknown (origin : Option Nat) (request : Request)
  | observeUnknown (origin : Option Nat) (request : Request)
  | recordUnknown (id : Nat) (origin : Option Nat) (request : Request)
  | observeSuccess (origin : Option Nat) (request : Request)
  | observeFailure (origin : Option Nat) (request : Request)
  | stop | restart
  deriving DecidableEq, BEq, Repr

/-- 対象のスレッドが存在する。 -/
def existsThread (s : View) (id : Nat) : Prop := (findThread s id).isSome = true

/-- 内容が依頼なら operator の書き込みである。 -/
def validContent (actor : Actor) (content : Content) : Bool :=
  match content with
  | .request _ => actor == .operator
  | .unknown _ _ => false
  | .report _ _ => false
  | .note _ => true

/--
各操作の前提。自動記録先は選択時に存在し、アーカイブされていない。general と判断した
内容の宛先は general である。追記試行は選択済みの内容・宛先と一致するが、選択後に
アーカイブされうる。判断の正確さや参照元の意味の対応は検証せず、試行の発生も保証しない。
-/
def Enabled (s : View) (e : Event) : Prop :=
  match e with
  | .stop => s.running = true
  | .restart => s.running = false
  | .create actor id _ => s.running = true ∧ actor = .operator ∧ ¬ existsThread s id
  | .redefine actor id _ => s.running = true ∧ actor = .operator ∧ existsThread s id
  | .archive actor id => s.running = true ∧ actor = .operator ∧ existsThread s id ∧ id ≠ general
  | .append actor id content => s.running = true ∧ existsThread s id ∧ validContent actor content = true
  | .receive _ => s.running = true
  | .receiveNotice entry => s.running = true ∧ s.volatile.notifications.contains entry = true
  | .receiveOperatorEntry entry =>
      s.running = true ∧ entry.author = .operator ∧ s.durable.entries.contains entry = true ∧
        s.volatile.receivedNotices.contains entry = true
  | .selectRoute intent _ id _ =>
      s.running = true ∧ existsThread s id ∧ isArchived s id = false ∧
        (intent = .general → id = general)
  | .route intent sources id body _ =>
      s.running = true ∧ existsThread s id ∧ (intent = .general → id = general) ∧
        s.volatile.selectedRoute = some ⟨intent, sources, id, body⟩
  | .pull actor id => s.running = true ∧ actor = .operator ∧ existsThread s id
  | .recordPosition id _ => s.running = true ∧ existsThread s id
  | .dialogue actor => s.running = true ∧ actor = .operator
  | .send actor _ _ => s.running = true ∧ actor = .assistant
  | .autoReplayUnknown _ _ => False
  | .observeUnknown origin request => s.running = true ∧
      s.volatile.attempts.contains (origin, request) = true
  | .recordUnknown id origin request =>
      s.running = true ∧ existsThread s id ∧ s.volatile.lastUnknown = some (origin, request)
  | .observeSuccess origin request | .observeFailure origin request =>
      s.running = true ∧ s.volatile.attempts.contains (origin, request) = true

/-- 操作の結果。成功観測は外部の根拠が正しいという前提のもとで記録する。 -/
def next (s : View) : Event → View
  | .create _ id definition =>
      { s with durable := { s.durable with threads := s.durable.threads ++ [⟨id, definition, false⟩] } }
  | .redefine _ id definition => changeThread s id (fun thread => { thread with definition := definition })
  | .archive _ id => changeThread s id (fun thread => { thread with archived := true })
  | .append actor id content =>
      if isArchived s id then rejectArchived s id else appendEntry s ⟨id, actor, content⟩
  | .receive event => { s with volatile := { s.volatile with received := s.volatile.received ++ [event] } }
  | .receiveNotice entry => { s with volatile := { s.volatile with
      lastNotice := some entry.thread, receivedNotices := s.volatile.receivedNotices ++ [entry] } }
  | .receiveOperatorEntry entry =>
      { s with volatile := { s.volatile with receivedEntries := s.volatile.receivedEntries ++ [entry] } }
  | .selectRoute intent sources id body =>
      { s with volatile := { s.volatile with selectedRoute := some ⟨intent, sources, id, body⟩ } }
  | .route _ sources id body written =>
      let result := if isArchived s id then rejectArchived s id
        else if written then appendEntry s ⟨id, .assistant, .report sources body⟩
        else { s with volatile := { s.volatile with rejectedArchive := none } }
      { result with volatile := { result.volatile with selectedRoute := none } }
  | .pull _ id =>
      let entries := s.durable.entries.filter (fun entry => entry.thread == id)
      { s with volatile := { s.volatile with lastPull := some (id, entries) } }
  | .recordPosition id position =>
      let positions := (s.durable.readPositions.filter (fun item => item.1 != id)) ++ [(id, position)]
      { s with durable := { s.durable with readPositions := positions } }
  | .dialogue _ => s
  | .send _ origin request =>
      { s with volatile := { s.volatile with attempts := s.volatile.attempts ++ [(origin, request)] } }
  | .autoReplayUnknown _ _ => s
  | .observeUnknown origin request =>
      { s with volatile := { s.volatile with lastUnknown := some (origin, request) } }
  | .recordUnknown id origin request =>
      if isArchived s id then rejectArchived s id else appendEntry s ⟨id, .assistant, .unknown origin request⟩
  | .observeSuccess origin request =>
      { s with volatile := { s.volatile with successes := s.volatile.successes ++ [(origin, request)] } }
  | .observeFailure origin request =>
      { s with volatile := { s.volatile with failures := s.volatile.failures ++ [(origin, request)] } }
  | .stop => { s with running := false, volatile := emptyVolatile }
  | .restart => { s with running := true, volatile := emptyVolatile }

/-- 一段の意味上の遷移。実行層や分類器の実装を表さない。 -/
def Step (s : View) (e : Event) (t : View) : Prop := Enabled s e ∧ t = next s e

/-- 同じ中間状態をつなぐ有限履歴。 -/
inductive Run : View → List Event → View → Prop where
  | nil (s : View) : Run s [] s
  | cons {s u t : View} {e : Event} {es : List Event} :
      Step s e u → Run u es t → Run s (e :: es) t

/--
**役割**: 作成・定義変更・アーカイブ・pull・ユーザー対話は operator の操作であり、
conductor への送信は assistant が行う。依頼の作成も operator に限る。
-/
def Roles (e : Event) : Prop :=
  match e with
  | .create actor _ _ | .redefine actor _ _ | .archive actor _ | .pull actor _ | .dialogue actor =>
      actor = .operator
  | .send actor _ _ => actor = .assistant
  | .append actor _ (.request _) => actor = .operator
  | _ => True

/-- **general のアーカイブ禁止**: general をアーカイブする操作は許さない。拒否の表示方法は定めない。 -/
def GeneralArchiveForbidden (e : Event) : Prop :=
  match e with
  | .archive _ id => id ≠ general
  | _ => True

/--
**追記と訂正**: 一段の前にある書き込みは同じ順序の prefix として残る。
訂正は後続の書き込みで行う。内容の正確さや永久保存の実装は保証しない。
-/
def AppendOnly (s t : View) : Prop := ∃ suffix, t.durable.entries = s.durable.entries ++ suffix

/--
**自動記録先の選択**: assistant は選択時にアーカイブ済みのスレッドを自動記録先に選ばない。
内容や宛先の意味上の適切さ、選択の発生、後続の追記成功は保証しない。
-/
def AutoSelectionExcludesArchived (s : View) (e : Event) : Prop :=
  match e with
  | .selectRoute _ _ id _ => existsThread s id ∧ isArchived s id = false
  | _ => True

/-- **選択と追記試行の対応**: 自動追記は選択した判断・参照元・宛先・内容に限る。 -/
def AutoRouteRequiresSelection (s : View) (e : Event) : Prop :=
  match e with
  | .route intent sources id body _ => s.volatile.selectedRoute = some ⟨intent, sources, id, body⟩
  | _ => True

/--
**アーカイブへの追記拒否**: 手動の追記でも選択後の自動追記でも、対象がアーカイブ済みなら
履歴を変えず、アーカイブ済みであることを返す。再振り分け・再試行は定めない。
-/
def ArchivedRejects (s : View) (e : Event) (t : View) : Prop :=
  match e with
  | .append _ id _ | .route _ _ id _ _ | .recordUnknown id _ _ =>
      isArchived s id = true → t.durable.entries = s.durable.entries ∧
        t.volatile.rejectedArchive = some id
  | _ => True

/--
**general と判断した内容の追記試行**: assistant が未分類または個別の話題に整理しないと
判断した内容の宛先選択と追記試行は general を向く。判断の正確性や網羅性を検証せず、
選択後の試行の発生や追記の成功も保証しない。別の内容を他のスレッドに書くことや、
複数イベントをまとめることを妨げない。general が追記できない場合の扱いは未決。
-/
def GeneralDecisionTargetsGeneral (e : Event) : Prop :=
  match e with
  | .selectRoute .general _ id _ | .route .general _ id _ _ => id = general
  | _ => True

/-- **通知の観測**: assistant が受け取ったとする通知は、先に生成された通知である。 -/
def NoticeNeedsPush (s : View) (e : Event) : Prop :=
  match e with
  | .receiveNotice entry => s.volatile.notifications.contains entry = true
  | _ => True

/--
**operator の内容の観測**: assistant が受け取る内容は、同じスレッドにある operator の書き込みで、
その書き込みに対応する通知を受領済み。対応元は論理的な情報で、通知本文・配送方式・
通知単位 ID や受領の必達は定めない。同一内容の重複した書き込みの個別識別は未モデル化。
-/
def OperatorEntryNeedsNotice (s : View) (e : Event) : Prop :=
  match e with
  | .receiveOperatorEntry entry => entry.author = .operator ∧ s.durable.entries.contains entry = true ∧
      s.volatile.receivedNotices.contains entry = true
  | _ => True

/--
**停止・再開時の保持**: 本体・定義・アーカイブ・履歴・既読位置の保存済み view は変えず、
この基底 view の一時状態は消える。稼働中の pull に伴う投稿単位の既読は別の `Read` slice
で表す。保存は best effort であり、保存が追いつかなければ再開後に未読が再出現しうる。
基底の pull と保存位置記録は別操作で、読了・処理・配送の証拠ではない。
物理的な保存成功や process crash 以前の操作の commit 点は保証しない。
-/
def RestartPreserves (s : View) (e : Event) (t : View) : Prop :=
  match e with
  | .stop | .restart => t.durable = s.durable ∧ t.volatile = emptyVolatile
  | _ => True

/-- **不明と送信試行の対応**: 観測には同値の送信試行が必要。個別試行の相関は #1193 に未接続。 -/
def UnknownNeedsAttempt (s : View) (e : Event) : Prop :=
  match e with
  | .observeUnknown origin request => s.volatile.attempts.contains (origin, request) = true
  | _ => True

/-- **不明記録の対応**: スレッドへの任意の記録は観測した異常結果に対応する。 -/
def UnknownRecordNeedsOrigin (s : View) (e : Event) : Prop :=
  match e with
  | .recordUnknown _ origin request => s.volatile.lastUnknown = some (origin, request)
  | _ => True

/--
**結果不明の記録と返却**: 結果不明の観測は異常な tool 結果として記録する。assistant への
明示入力は Agent 層で別に表す。実際の相関・保存・返却の接続は #1193 に未検証。
-/
def UnknownIsReturned (e : Event) (t : View) : Prop :=
  match e with
  | .observeUnknown origin request => t.volatile.lastUnknown = some (origin, request)
  | _ => True

/--
**結果不明試行の自動再送禁止**: `autoReplayUnknown` は結果不明となった同じ試行を
harness が LLM の新しい呼び出しなしに送り直す操作を表す。これは許可されない。
実際の試行・結果・自動操作をこの事象に正しく対応付ける責務は #1193 に未接続。
新しい LLM 呼び出しや、明確な送信前失敗の方針はここで禁止しない。
-/
def NoAutoReplayUnknown (e : Event) : Prop :=
  match e with
  | .autoReplayUnknown _ _ => False
  | _ => True

/--
**不明と成功・失敗の分離**: 結果不明の観測だけでは成功も失敗も記録しない。
別の証拠の妥当性・取得や、結果不明の外部への記録が必ず成功することは保証しない。
-/
def UnknownDoesNotSettle (s : View) (e : Event) (t : View) : Prop :=
  match e with
  | .observeUnknown _ _ => t.volatile.successes = s.volatile.successes ∧ t.volatile.failures = s.volatile.failures
  | _ => True

/--
**受付の観測**: 成功は UDS queue 受付までであり、処理や回答の完了ではない。
同値の送信試行が先に必要だが、それだけで個別試行の相関は保証しない。
-/
def SuccessNeedsAttempt (s : View) (e : Event) : Prop :=
  match e with
  | .observeSuccess origin request => s.volatile.attempts.contains (origin, request) = true
  | _ => True

end Ensemble.Flow.ThreadDialogue
