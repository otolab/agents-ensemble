import «core».src.session.Contract

/-! #1344 の初回4入力と追加2状態列。仮置きの予測を TS の実測とは別に実行する。
同じ入力の出典: https://github.com/otolab/agents-ensemble/issues/1344#issuecomment-7906523380
全域探索・実 queue の検証ではない。 -/
namespace SessionMessageContractChecks
open SessionMessageContract

/-- [仮置き・検査入力] case ID、要求、代役 callback の結果条件。
入力拒否例でも条件は与えるが、モデルは callback 呼出しを予測しない。 -/
def cases : List (String × Request × Bool) := [
  ("normal", ⟨11, "hello", .omitted⟩, true),
  ("invalid-text", ⟨12, " ", .omitted⟩, true),
  ("callback-false", ⟨13, "hello", .value .idle⟩, false),
  ("explicit-null", ⟨14, "hello", .explicitNull⟩, true)]

/-- [仮置き・予測] callback 要求と応答候補を独立した列として保持する。
callback の結果条件は呼出しの要否を決める prepare へ渡さない。 -/
def predictions : List (String × List CallbackInput × Response) :=
  cases.map fun (id, request, result) =>
    (id, callbackRequests (prepare request), responseCandidate request result)

#eval predictions

-- 仮置きの帰結。TS の観測期待値はここから設定しない。
#guard predictions == [
  ("normal", [⟨"hello", .next⟩], ⟨11, .queued .next⟩),
  ("invalid-text", [], ⟨12, .error (-32602)⟩),
  ("callback-false", [⟨"hello", .idle⟩], ⟨13, .error (-32602)⟩),
  ("explicit-null", [], ⟨14, .error (-32602)⟩)]

-- 結果 false は呼ぶ要否を変えない。入力検査の拒否と callback の拒否を潰さない。
#guard callbackRequests (prepare ⟨13, "hello", .value .idle⟩) == [⟨"hello", .idle⟩]
#guard callbackRequests (prepare ⟨12, " ", .omitted⟩) == []

-- 比較器の感度：回数、本文、delivery、応答 id、成功と code の差を保持する。
#guard ([⟨"hello", .next⟩] : List CallbackInput) != []
#guard (⟨"hello", .next⟩ : CallbackInput) != ⟨"changed", .next⟩
#guard (⟨"hello", .next⟩ : CallbackInput) != ⟨"hello", .idle⟩
#guard (⟨11, .queued .next⟩ : Response) != ⟨12, .queued .next⟩
#guard (Reply.queued .next) != .error (-32602)
#guard (Reply.error (-32602)) != .error (-32603)

/-- [仮置き・有限再生] 初期状態を含む状態列。無効な段は比較可能な no-op にしない。
追加の入力と観測条件は実行前コメント 7906727791 に固定した。 -/
def runAttempt (state : Attempt) : List Event → Option (List Attempt)
  | [] => some [state]
  | event :: rest => do
    let next ← stepAttempt state event
    let suffix ← runAttempt next rest
    pure (state :: suffix)

/-- [仮置き・予測] id 21、hello/省略、結果 true、受信。内部書込みは再生しない。 -/
def deferredTrace : Option (List Attempt) :=
  runAttempt (beginAttempt ⟨21, "hello", .omitted⟩).1 [.callbackResult true, .receive]

/-- [仮置き・予測] id 22、同じ正常本文、切断してから結果 true。
候補まで進めるが、閉じた peer での受信イベントは許さない。 -/
def disconnectedTrace : Option (List Attempt) :=
  runAttempt (beginAttempt ⟨22, "hello", .omitted⟩).1 [.peerClosed, .callbackResult true]

#eval ("deferred-result", (beginAttempt ⟨21, "hello", .omitted⟩).2, deferredTrace)
#eval ("peer-disconnect", (beginAttempt ⟨22, "hello", .omitted⟩).2, disconnectedTrace)

#guard deferredTrace == some [
  ⟨21, .waiting ⟨"hello", .next⟩, true, none⟩,
  ⟨21, .candidate (.queued .next), true, none⟩,
  ⟨21, .candidate (.queued .next), true, some ⟨21, .queued .next⟩⟩]
#guard disconnectedTrace == some [
  ⟨22, .waiting ⟨"hello", .next⟩, true, none⟩,
  ⟨22, .waiting ⟨"hello", .next⟩, false, none⟩,
  ⟨22, .candidate (.queued .next), false, none⟩]
#guard (beginAttempt ⟨21, "hello", .omitted⟩).2 == [⟨"hello", .next⟩]
#guard (beginAttempt ⟨22, "hello", .omitted⟩).2 == [⟨"hello", .next⟩]
#guard stepAttempt (beginAttempt ⟨21, "hello", .omitted⟩).1 .receive == none
#guard stepAttempt ⟨22, .candidate (.queued .next), false, none⟩ .receive == none

-- 新たに区別した結果待ち／候補、peer 開閉、受信の有無を消すと検査が失敗する。
-- モデル内の負例であり、内部候補の時点を TS で観測できたことにはならない。
#guard (Phase.waiting ⟨"hello", .next⟩) != .candidate (.queued .next)
#guard (⟨22, .waiting ⟨"hello", .next⟩, true, none⟩ : Attempt) !=
  ⟨22, .waiting ⟨"hello", .next⟩, false, none⟩
#guard (⟨21, .candidate (.queued .next), true, none⟩ : Attempt) !=
  ⟨21, .candidate (.queued .next), true, some ⟨21, .queued .next⟩⟩

end SessionMessageContractChecks
