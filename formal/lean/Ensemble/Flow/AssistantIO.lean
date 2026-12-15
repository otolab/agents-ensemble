/-! # assistant の入出力（#1220）

共有スレッドを介する入出力の小さな slice。operator の書込みと assistant の保存成功は
外部観測として与える。通知は thread ID のみで、本文は保存済み履歴を読む。Agent 送信と
conductor への外部送信は別の操作である。保存・通知・外部操作の実行、ID 供給、実際の
試行相関、reopen と実保存への接続は未接続。watch 取込みと ack は別途扱う。
-/
namespace Ensemble.Flow.AssistantIO

/-- スレッドとスレッド内の投稿を識別する抽象参照。実 ID との対応は未接続。 -/
structure PostRef where
  thread : Nat
  entry : Nat
  deriving DecidableEq, BEq, Repr

/-- conductor への操作結果。成功の意味は操作ごとの外部境界に依存する。 -/
inductive Outcome where
  | success | failure | unknown
  deriving DecidableEq, BEq, Repr

/-- 投稿の主体。 -/
inductive Author where
  | operator | assistant
  deriving DecidableEq, BEq, Repr

/-- 質問の外部相関と回答本文は、投稿参照とは別の抽象値。 -/
inductive Content where
  | note (body : Nat)
  | question (conductor question : Nat)
  | answer (body : Nat)
  | attempt (conductor question answer : Nat)
  | messageAttempt (conductor body : Nat)
  | result (outcome : Outcome)
  deriving DecidableEq, BEq, Repr

/-- 共有スレッドの保存済み投稿。参照は直接の投稿を指す。 -/
structure Post where
  key : PostRef
  author : Author
  content : Content
  ref : Option PostRef
  deriving DecidableEq, BEq, Repr

/-- 保存済み投稿を、archive 状態とは独立に検索する。 -/
def resolve (posts : List Post) (key : PostRef) : Option Post :=
  posts.find? (fun post => post.key == key)

/-- 待機候補は operator の投稿か watch 報告。通知と投稿本文ではない。 -/
inductive Input where
  | operator (post : PostRef)
  | watch (report : Nat)
  deriving DecidableEq, BEq, Repr

/-- 永続投稿と、一時的な通知・候補・送信状態。停止は一時状態を消す。 -/
structure View where
  posts : List Post := []
  archived : List Nat := []
  notices : List Nat := []
  operatorPending : List PostRef := []
  watchPending : List Nat := []
  selected : Option Input := none
  agentBusy : Bool := false
  freshAttempts : List PostRef := []
  sent : List PostRef := []
  observed : List (PostRef × Outcome) := []
  running : Bool := true
  deriving DecidableEq, BEq, Repr

/-- 空の稼働状態。 -/
def initial : View := {}

/-- 回答とその直接参照の解決結果。失敗理由と外部宛先を区別する。 -/
inductive AnswerTarget where
  | missingAnswer | notAnswer | noRef | missingRef | notQuestion
  | target (conductor question body : Nat)
  deriving DecidableEq, BEq, Repr

/-- 保存済みの OQ 投稿への直接 ref からだけ、回答の送信内容を作る。 -/
def answerTarget (posts : List Post) (answer : PostRef) : AnswerTarget :=
  match resolve posts answer with
  | none => .missingAnswer
  | some response =>
    if response.author != .operator then .notAnswer else
      match response.content, response.ref with
      | .answer _, none => .noRef
      | .answer body, some target =>
        match resolve posts target with
        | none => .missingRef
        | some question =>
          if question.author != .assistant then .notQuestion else
            match question.content with
            | .question conductor id => .target conductor id body
            | _ => .notQuestion
      | _, _ => .notAnswer

/-- 利用者が指定した投稿 ID が未使用であれば保存する。失敗は変更しない。 -/
def save (s : View) (post : Post) (persisted : Bool) : Option View :=
  if !s.running || !persisted || s.archived.contains post.key.thread || (resolve s.posts post.key).isSome then none
  else some { s with posts := s.posts ++ [post] }

/-- operator 投稿と watch の待機候補を比較する。選択は実行中の割込みではない。 -/
def choose (s : View) : Option Input :=
  match s.operatorPending.head? with
  | some post => some (.operator post)
  | none => s.watchPending.head?.map Input.watch

/-- 同じ試行を参照する結果が既に保存されているか。 -/
def hasResult (s : View) (attempt : PostRef) : Bool :=
  s.posts.any (fun post => post.author == .assistant && post.ref == some attempt &&
    match post.content with | .result _ => true | _ => false)

/-- 論理的な操作。保存成功の外部観測は bool で表し、失敗は状態変更を伴わない。 -/
inductive Event where
  | saveQuestion (key : PostRef) (conductor question : Nat) (persisted : Bool)
  | operatorWrite (key : PostRef) (content : Content) (ref : Option PostRef) (persisted : Bool)
  | notify (thread : Nat)
  | readThread (thread : Nat)
  | watch (report : Nat)
  | select
  | startAgent
  | finishAgent
  | saveAnswerAttempt (answer attempt : PostRef) (persisted : Bool)
  | saveMessageAttempt (origin : Option PostRef) (attempt : PostRef) (conductor body : Nat) (persisted : Bool)
  | sendAttempt (attempt : PostRef)
  | observeResult (attempt : PostRef) (outcome : Outcome)
  | archive (thread : Nat)
  | reopenResult (attempt : PostRef) (persisted : Bool)
  | saveResult (attempt result : PostRef) (outcome : Outcome) (persisted : Bool)
  | stop | restart
  deriving DecidableEq, BEq, Repr

/-- 通知・読取り・Agent 送信・外部試行を別段に進める。none は不正または保存失敗。 -/
def advance (s : View) : Event → Option View
  | .saveQuestion key conductor question persisted =>
      save s ⟨key, .assistant, .question conductor question, none⟩ persisted
  | .operatorWrite key content ref persisted =>
      match content with
      | .note _ | .answer _ => save s ⟨key, .operator, content, ref⟩ persisted
      | _ => none
  | .notify thread =>
      if s.running && s.posts.any (fun post => post.key.thread == thread && post.author == .operator) then
        some { s with notices := s.notices ++ [thread] } else none
  | .readThread thread =>
      if !s.running then none else
        let posts := s.posts.filter (fun post => post.key.thread == thread && post.author == .operator)
        let pending := posts.foldl (fun acc post =>
          if acc.contains post.key then acc else acc ++ [post.key]) s.operatorPending
        some { s with notices := s.notices.filter (· != thread), operatorPending := pending }
  | .watch report => if s.running then some { s with watchPending := s.watchPending ++ [report] } else none
  | .select =>
      if !s.running || s.selected.isSome || s.agentBusy then none else
        match choose s with
        | none => none
        | some (.operator post) =>
            some { s with selected := some (.operator post), operatorPending := s.operatorPending.erase post }
        | some (.watch report) =>
            some { s with selected := some (.watch report), watchPending := s.watchPending.erase report }
  | .startAgent =>
      if !s.running || s.agentBusy || s.selected.isNone then none
      else some { s with agentBusy := true, selected := none }
  | .finishAgent => if s.running && s.agentBusy then some { s with agentBusy := false } else none
  | .saveAnswerAttempt answer attempt persisted =>
      if attempt.thread != answer.thread then none else
        match answerTarget s.posts answer with
        | .target conductor question body => do
            let saved ← save s ⟨attempt, .assistant, .attempt conductor question body, some answer⟩ persisted
            some { saved with freshAttempts := saved.freshAttempts ++ [attempt] }
        | _ => none
  | .saveMessageAttempt origin attempt conductor body persisted =>
      let validOrigin := match origin with
        | none => true
        | some key => key.thread == attempt.thread &&
            (resolve s.posts key).any (fun post => post.author == .operator)
      if !validOrigin then none else do
        let saved ← save s ⟨attempt, .assistant, .messageAttempt conductor body, origin⟩ persisted
        some { saved with freshAttempts := saved.freshAttempts ++ [attempt] }
  | .sendAttempt attempt =>
      if s.running && s.freshAttempts.contains attempt then
        some { s with freshAttempts := s.freshAttempts.erase attempt, sent := s.sent ++ [attempt] }
      else none
  | .observeResult attempt outcome =>
      if s.running && s.sent.contains attempt && !(s.observed.any (fun x => x.1 == attempt)) then
        some { s with observed := s.observed ++ [(attempt, outcome)] }
      else none
  | .archive thread =>
      if s.running && thread != 0 && !s.archived.contains thread then
        some { s with archived := s.archived ++ [thread] } else none
  | .reopenResult attempt persisted =>
      if s.running && persisted && s.archived.contains attempt.thread &&
          s.observed.any (fun result => result.1 == attempt) then
        some { s with archived := s.archived.erase attempt.thread } else none
  | .saveResult attempt result outcome persisted =>
      if result.thread != attempt.thread || !s.observed.contains (attempt, outcome) || hasResult s attempt then none
      else save s ⟨result, .assistant, .result outcome, some attempt⟩ persisted
  | .stop => if !s.running then none else some { s with
      running := false, notices := [], operatorPending := [], watchPending := [], selected := none,
      agentBusy := false, freshAttempts := [], sent := [], observed := [] }
  | .restart => if s.running then none else some { s with running := true }

/-- 一段と同じ中間状態を共有する有限履歴。 -/
def Step (s : View) (e : Event) (t : View) : Prop := advance s e = some t

/-- 一続きの有限履歴。外部の進行や実装の到達性を意味しない。 -/
inductive Run : View → List Event → View → Prop where
  | nil (s : View) : Run s [] s
  | cons {s u t : View} {e : Event} {es : List Event} :
      Step s e u → Run u es t → Run s (e :: es) t

/-- operator 候補が待機中なら、候補選択はその先頭を返す。 -/
theorem operatorFirst (s : View) (post : PostRef) (rest : List PostRef)
    (pending : s.operatorPending = post :: rest) : choose s = some (.operator post) := by
  simp [choose, pending]

/-- 実行中は新しい Agent 送信を開始できない。 -/
theorem noConcurrentAgent (s : View) (busy : s.agentBusy = true) :
    advance s .startAgent = none := by
  simp [advance, busy]

/-- archive 済みスレッドへの投稿保存は、保存観測の値にかかわらず拒否する。 -/
theorem archiveBlocksSave (s : View) (post : Post) (persisted : Bool)
    (archived : s.archived.contains post.key.thread = true) : save s post persisted = none := by
  have member : post.key.thread ∈ s.archived := by simpa using archived
  simp [save, member]

/-- OQ として直接解決できない回答からは試行を保存できない。 -/
theorem noGuessedAnswer (s : View) (answer attempt : PostRef) (persisted : Bool)
    (missing : answerTarget s.posts answer = .missingRef) :
    advance s (.saveAnswerAttempt answer attempt persisted) = none := by
  simp [advance, missing]

/-- 参照先が OQ でなければ試行を保存できない。 -/
theorem noNonQuestionAnswer (s : View) (answer attempt : PostRef) (persisted : Bool)
    (notQuestion : answerTarget s.posts answer = .notQuestion) :
    advance s (.saveAnswerAttempt answer attempt persisted) = none := by
  simp [advance, notQuestion]

/-- 停止後は保存投稿を保ち、一時的な試行送信権を消す。 -/
theorem stopKeepsPosts (s t : View) (h : Step s .stop t) :
    t.posts = s.posts ∧ t.freshAttempts = [] := by
  simp [Step, advance] at h
  rcases h with ⟨_, rfl⟩
  exact ⟨rfl, rfl⟩

end Ensemble.Flow.AssistantIO
