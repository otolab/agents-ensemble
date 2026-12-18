import OperatorAgent.AssistantIO.Proof

/-! # assistant 入出力の有限履歴

同じ `advance` を順につないだ例であり、実装での進行や配送を示さない。
-/
namespace OperatorAgent.AssistantIO.Checks

open OperatorAgent.AssistantIO

/-- 有限列を途中失敗で止め、一続きの状態として計算する。 -/
def run (s : View) : List Event → Option View
  | [] => some s
  | event :: rest => do
      let next ← advance s event
      run next rest

/-- 質問・回答・試行・結果の投稿参照。回答は別スレッドに置く。 -/
def question : PostRef := ⟨1, 10⟩
/-- operator が書いた回答。 -/
def answer : PostRef := ⟨2, 20⟩
/-- 回答の送信試行。 -/
def attempt : PostRef := ⟨2, 21⟩
/-- 試行に対応する結果。 -/
def result : PostRef := ⟨2, 22⟩

/-- 保存済み質問・回答から、通知なしに本文を読み直し Agent に渡す履歴。 -/
def readHistory : List Event := [
  .saveQuestion question 7 8 true,
  .operatorWrite answer (.answer 9) (some question) true,
  .watch 100, .readThread 2, .select, .startAgent]
/-- 再読後の状態。 -/
def readState : Option View := run initial readHistory
#guard readState.isSome
#guard readState.map (fun s => s.agentBusy) == some true
#guard readState.map (fun s => s.watchPending) == some [100]
#guard readState.bind (fun s => resolve s.posts answer) ==
  some ⟨answer, .operator, .answer 9, some question⟩
#guard readState.bind (fun s => advance s .startAgent) == none

/-- 回答試行の保存から結果を記録する、上の履歴に続く経路。 -/
def sendHistory (outcome : Outcome) : List Event := [
  .finishAgent, .saveAnswerAttempt answer attempt true,
  .sendAttempt attempt, .observeResult attempt outcome,
  .saveResult attempt result outcome true]
/-- 同一遷移による OQ 往復。 -/
def sendState (outcome : Outcome) : Option View := run initial (readHistory ++ sendHistory outcome)
#guard (sendState .success).isSome
#guard (sendState .failure).isSome
#guard (sendState .unknown).isSome
#guard (sendState .unknown).bind (fun s => resolve s.posts result) ==
  some ⟨result, .assistant, .result .unknown, some attempt⟩
#guard (sendState .success).bind (fun s => resolve s.posts attempt) ==
  some ⟨attempt, .assistant, .attempt 7 8 9, some answer⟩

/-- 実際に受領した通知は thread ID だけで、本文は別の読取りで得る。 -/
def notified := run initial [
  .operatorWrite answer (.note 3) none true, .notify 2]
#guard notified.map (fun s => s.notices) == some [2]
#guard notified.map (fun s => s.operatorPending) == some []
#guard (notified.bind fun s => advance s (.readThread 2)).map (fun s => s.operatorPending) == some [answer]
#guard (notified.bind fun s => run s [.stop, .restart, .readThread 2]).map
  (fun s => s.operatorPending) == some [answer]

/-- 未保存結果は unknown 投稿と異なる。再開だけで旧試行は送信できない。 -/
def beforeSend := run initial (readHistory ++ [.finishAgent, .saveAnswerAttempt answer attempt true])
/-- 送信前の停止・再開。 -/
def afterRestart := beforeSend.bind fun s => run s [.stop, .restart]
#guard afterRestart.map (fun s => hasResult s attempt) == some false
#guard afterRestart.bind (fun s => advance s (.sendAttempt attempt)) == none
/-- 送信後に停止しても、結果なしを成功・失敗・unknown と推定しない。 -/
def afterSentRestart := beforeSend.bind fun s => run s [.sendAttempt attempt, .stop, .restart]
#guard afterSentRestart.map (fun s => hasResult s attempt) == some false
#guard afterSentRestart.bind (fun s => advance s (.sendAttempt attempt)) == none
-- 新しい判断による別試行は、同じ回答からでも妨げない。
#guard (afterSentRestart.bind fun s => advance s (.saveAnswerAttempt answer ⟨2, 23⟩ true)).isSome

/-- 不存在または OQ でない直接参照を区別し、推測で送信しない。 -/
def invalidState := run initial [
  .saveQuestion question 7 8 true,
  .operatorWrite ⟨2, 1⟩ (.note 5) none true,
  .operatorWrite ⟨2, 2⟩ (.answer 9) (some ⟨3, 99⟩) true,
  .operatorWrite ⟨2, 3⟩ (.answer 9) (some ⟨2, 1⟩) true]
#guard invalidState.map (fun s => answerTarget s.posts ⟨2, 2⟩) == some .missingRef
#guard invalidState.map (fun s => answerTarget s.posts ⟨2, 3⟩) == some .notQuestion
#guard invalidState.bind (fun s => advance s (.saveAnswerAttempt ⟨2, 2⟩ attempt true)) == none
#guard invalidState.bind (fun s => advance s (.saveAnswerAttempt ⟨2, 3⟩ attempt true)) == none

/-- 同じ質問への別回答は各試行の結果として扱い、assistant 側で一律拒否しない。 -/
def twoAnswers := run initial [
  .saveQuestion question 7 8 true,
  .operatorWrite answer (.answer 9) (some question) true,
  .operatorWrite ⟨2, 24⟩ (.answer 10) (some question) true,
  .saveAnswerAttempt answer attempt true, .sendAttempt attempt,
  .observeResult attempt .success, .saveResult attempt result .success true,
  .saveAnswerAttempt ⟨2, 24⟩ ⟨2, 25⟩ true, .sendAttempt ⟨2, 25⟩,
  .observeResult ⟨2, 25⟩ .failure, .saveResult ⟨2, 25⟩ ⟨2, 26⟩ .failure true]
#guard twoAnswers.isSome
#guard twoAnswers.bind (fun s => resolve s.posts ⟨2, 26⟩) ==
  some ⟨⟨2, 26⟩, .assistant, .result .failure, some ⟨2, 25⟩⟩

/-- 通常文から assistant が送信先と内容を選んだ一例。 -/
def messageState := run initial [
  .operatorWrite answer (.note 5) none true,
  .saveMessageAttempt (some answer) attempt 7 6 true,
  .sendAttempt attempt, .observeResult attempt .unknown,
  .saveResult attempt result .unknown true]
#guard messageState.isSome
#guard messageState.bind (fun s => resolve s.posts attempt) ==
  some ⟨attempt, .assistant, .messageAttempt 7 6, some answer⟩
#guard (messageState.bind fun s => advance s (.saveMessageAttempt none ⟨2, 27⟩ 7 6 true)).isSome

/-- 結果の保存失敗を新たな conductor 送信と混同しない。 -/
def observed := run initial (readHistory ++ [.finishAgent, .saveAnswerAttempt answer attempt true,
  .sendAttempt attempt, .observeResult attempt .failure])
#guard observed.bind (fun s => advance s (.saveResult attempt result .failure false)) == none
#guard (observed.bind fun s => advance s (.saveResult attempt result .failure true)).isSome
#guard observed.bind (fun s => advance s (.sendAttempt attempt)) == none

/-- 結果を観測した後に元スレッドが archive された競合。 -/
def archivedResult := observed.bind fun s => advance s (.archive 2)
#guard archivedResult.bind (fun s => advance s (.saveResult attempt result .failure true)) == none
#guard archivedResult.bind (fun s => advance s (.reopenResult attempt false)) == none
#guard archivedResult.bind (fun s => advance s (.sendAttempt attempt)) == none
/-- reopen 成功後、同じ試行の結果を元スレッドへ保存する。 -/
def reopenedResult := archivedResult.bind fun s => run s [
  .reopenResult attempt true, .saveResult attempt result .failure true]
#guard reopenedResult.bind (fun s => resolve s.posts result) ==
  some ⟨result, .assistant, .result .failure, some attempt⟩
#guard reopenedResult.map (fun s => s.archived.contains 2) == some false
/-- reopen と結果保存の間に再び archive されれば、結果の保存は失敗する。 -/
def rearchivedResult := archivedResult.bind fun s => run s [.reopenResult attempt true, .archive 2]
#guard rearchivedResult.isSome
#guard rearchivedResult.bind (fun s => advance s (.saveResult attempt result .failure true)) == none
#guard rearchivedResult.map (fun s => hasResult s attempt) == some false
#guard rearchivedResult.bind (fun s => advance s (.sendAttempt attempt)) == none
/-- 再度 reopen して結果を保存しても、conductor への送信は増えない。 -/
def recoveredResult := rearchivedResult.bind fun s => run s [
  .reopenResult attempt true, .saveResult attempt result .failure true]
#guard recoveredResult.bind (fun s => resolve s.posts result) ==
  some ⟨result, .assistant, .result .failure, some attempt⟩
#guard recoveredResult.map (fun s => s.sent) == some [attempt]

#print axioms operatorFirst
#print axioms noConcurrentAgent
#print axioms archiveBlocksSave
#print axioms noGuessedAnswer
#print axioms noNonQuestionAnswer
#print axioms stopKeepsPosts

end OperatorAgent.AssistantIO.Checks
