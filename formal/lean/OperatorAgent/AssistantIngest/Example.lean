import OperatorAgent.AssistantIngest.Proof

/-! # 取込み計画の有限例

保存観測と永続状態の抽象例であり、実際の保存や再配送を保証しない。
-/
namespace OperatorAgent.AssistantIngest.Checks

open OperatorAgent.AssistantIO OperatorAgent.AssistantIngest

/-- 計画更新の拒否理由を有限例で取り出す。 -/
def updateError (result : Except UpdateError View) : Option UpdateError :=
  match result with | .error reason => some reason | .ok _ => none

/-- 報告を分割する一件目。 -/
def x : Post := ⟨⟨1, 1⟩, .assistant, .note 10, none⟩
/-- 二報告を統合する二件目。 -/
def y : Post := ⟨⟨2, 1⟩, .assistant, .note 20, none⟩
/-- 報告 7 を分割し、片方は報告 8 と統合する計画。 -/
def plan : Plan := ⟨5, [7, 8], [⟨x, [7]⟩, ⟨y, [7, 8]⟩]⟩
/-- 計画の同期保存が成功した状態。 -/
def committed : Option View := commit initial plan true
#guard validPlan plan
#guard committed.isSome
#guard commit initial plan false == none
#guard (committed.map fun s => admit s 7) == some (.existing 5)
#guard (committed.map fun s => admit s 9) == some .unplanned
#guard (committed.bind fun s => commit s ⟨6, [7], [⟨y, [7]⟩]⟩ true) == none
#guard commit initial ⟨6, [9], []⟩ true == none

/-- 一投稿の保存成功と次投稿の失敗。 -/
def partiallySaved : Option View := committed.map fun s => write (write s 5 x.key true) 5 y.key false
#guard partiallySaved.map (fun s => s.posts) == some [x]
#guard partiallySaved.map (fun s => canAck s 7) == some false
#guard partiallySaved.map (fun s => canAck s 8) == some false
#guard partiallySaved.bind (fun s => acknowledge s 7) == none
/-- 保存済み view を再開時に引き継ぎ、既保存投稿は追記せず残りを保存する。 -/
def resumed : Option View := partiallySaved.map fun s => write (write s 5 x.key true) 5 y.key true
#guard resumed.map (fun s => s.posts) == some [x, y]
#guard resumed.map (fun s => canAck s 7) == some true
#guard resumed.map (fun s => canAck s 8) == some true
#guard (resumed.bind fun s => acknowledge s 7).map (fun s => s.acknowledged) == some [7]
#guard resumed.map (fun s => admit s 7) == some (.existing 5)
#guard resumed.map (fun s => (write s 5 x.key true).posts) == some [x, y]

/-- 投稿 ID は同じでも本文の異なる既存投稿。 -/
def collisionPost : Post := { x with content := .note 99 }
/-- 他主体による衝突を観測した状態。 -/
def collision : Option View := committed.map fun s => { s with posts := [collisionPost] }
#guard collision.map (fun s => matchPost s x) == some .collision
#guard collision.map (fun s => (write s 5 x.key true).completed) == some []
#guard collision.map (fun s => canAck (write s 5 x.key true) 7) == some false
#guard collision.map (fun s => canAck s 9) == some false

/-- archive エラー後に assistant が一般スレッドへの記録を選んだ例。 -/
def movedY : Post := { y with key := ⟨0, 2⟩ }
/-- 保存済み x は変更せず、未保存 y のみを動かす判断。 -/
def movedPlan : Plan := ⟨5, [7, 8], [⟨x, [7]⟩, ⟨movedY, [7, 8]⟩]⟩
/-- 保存失敗は状態を保ち、書込みエラーとして assistant に渡す。 -/
def waiting := partiallySaved.bind fun s => reportFailure s ⟨5, y.key, .archived⟩
#guard waiting.isSome
#guard waiting.map (fun s => s.failures) == some [⟨5, y.key, .archived⟩]
#guard waiting.map (fun s => (write s 5 y.key true).posts) == some [x]
#guard waiting.map (fun s => canAck s 7) == some false
#guard waiting.map (fun s => admit s 7) == some (.existing 5)
/-- assistant が判断した計画は、保存が失敗すれば元計画のまま。 -/
def decided := waiting.bind fun s => decideUpdate s movedPlan
#guard decided.isSome
#guard decided.map (fun s => updateError (commitUpdate s false)) == some (some .persistenceFailed)
#guard decided.map (fun s => canAck s 7) == some false
#guard decided.map (fun s => (write s 5 movedY.key true).posts) == some [x]
/-- 更新の保存後にだけ、未保存部分を新たな宛先へ保存する。 -/
def updated := decided.bind fun s => (commitUpdate s true).toOption
#guard updated.isSome
#guard updated.map (fun s => s.posts) == some [x]
#guard updated.map (fun s => s.failures) == some []
#guard updated.map (fun s => canAck s 7) == some false
/-- 別経路では assistant が general でなく別スレッドを選ぶ。 -/
def movedOther : Post := { y with key := ⟨3, 2⟩ }
/-- 保存済み x を保ち、未保存 y を別スレッドへ動かす判断。 -/
def otherPlan : Plan := ⟨5, [7, 8], [⟨x, [7]⟩, ⟨movedOther, [7, 8]⟩]⟩
/-- 別スレッドへの更新を永続化した状態。 -/
def otherUpdated := (waiting.bind fun s => decideUpdate s otherPlan).bind fun s =>
  (commitUpdate s true).toOption
#guard otherUpdated.isSome
/-- 更新先が書込み前に archive された場合、判断待ちに戻る。 -/
def failedAgain := otherUpdated.bind fun s => reportFailure s ⟨5, movedOther.key, .archived⟩
#guard failedAgain.map (fun s => canAck s 7) == some false
#guard failedAgain.map (fun s => (write s 5 movedOther.key true).posts) == some [x]
/-- それとは別に、更新後の保存が成功し ack に至る有限経路。 -/
def afterUpdate := updated.map fun s => write s 5 movedY.key true
#guard afterUpdate.map (fun s => s.posts) == some [x, movedY]
#guard afterUpdate.map (fun s => canAck s 7) == some true
#guard afterUpdate.map (fun s => canAck s 8) == some true
#guard (afterUpdate.bind fun s => acknowledge s 7).map (fun s => s.acknowledged) == some [7]

/-- 移動される未保存投稿を、別の未保存投稿が直接参照する計画。 -/
def linkedY : Post := { y with ref := some x.key }
/-- 二件とも未保存なので、参照を明示的に修正できる。 -/
def linkedPlan : Plan := ⟨6, [9], [⟨x, [9]⟩, ⟨linkedY, [9]⟩]⟩
/-- 参照を古いまま残すと更新できない。 -/
def movedX : Post := { x with key := ⟨3, 1⟩ }
/-- 参照が古いままの判断。 -/
def danglingPlan : Plan := ⟨6, [9], [⟨movedX, [9]⟩, ⟨linkedY, [9]⟩]⟩
/-- assistant が参照も新しい投稿へ明示した判断。 -/
def adjustedPlan : Plan := ⟨6, [9], [⟨movedX, [9]⟩,
  ⟨{ linkedY with ref := some movedX.key }, [9]⟩]⟩
/-- 移動前の投稿への書込みエラー。 -/
def linkedWaiting := (commit initial linkedPlan true).bind fun s => reportFailure s ⟨6, x.key, .archived⟩
#guard (linkedWaiting.bind fun s => decideUpdate s danglingPlan).map (fun s => updateError (commitUpdate s true)) ==
  some (some .referenceConflict)
#guard ((linkedWaiting.bind fun s => decideUpdate s adjustedPlan).bind fun s =>
  (commitUpdate s true).toOption).isSome
/- 不整合で更新が拒否されても、assistant は判断を訂正できる。 -/
#guard (((linkedWaiting.bind fun s => decideUpdate s danglingPlan).bind fun s =>
  decideUpdate s adjustedPlan).bind fun s => (commitUpdate s true).toOption).isSome
/-- 保存済み投稿の ref は書き換えられず、参照先の移動も拒否する。 -/
def linkedSaved := (commit initial linkedPlan true).map fun s => write s 6 linkedY.key true
/-- 未保存の参照先についての書込みエラー。 -/
def linkedSavedWaiting := linkedSaved.bind fun s => reportFailure s ⟨6, x.key, .archived⟩
#guard (linkedSavedWaiting.bind fun s => decideUpdate s danglingPlan).map
  (fun s => updateError (commitUpdate s true)) == some (some .referenceConflict)
#guard (linkedSavedWaiting.bind fun s => decideUpdate s adjustedPlan).map
  (fun s => updateError (commitUpdate s true)) == some (some .savedChanged)
/-- 別の保存済み計画の未保存投稿にも、移動先変更の影響が及ぶ。 -/
def firstPlan : Plan := ⟨10, [10], [⟨x, [10]⟩]⟩
/-- 他計画が x を参照する。 -/
def referencingPlan : Plan := ⟨11, [11], [⟨linkedY, [11]⟩]⟩
/-- 未保存の x だけを移動する判断。 -/
def moveFirst : Plan := ⟨10, [10], [⟨movedX, [10]⟩]⟩
/-- 両計画が永続化され、x の保存エラーを受ける。 -/
def crossPlanWaiting := (commit initial firstPlan true).bind (fun s => commit s referencingPlan true) |>.bind
  (fun s => reportFailure s ⟨10, x.key, .archived⟩)
#guard (crossPlanWaiting.bind fun s => decideUpdate s moveFirst).map
  (fun s => updateError (commitUpdate s true)) == some (some .referenceConflict)
/-- 同じ ID を別計画へ予約しない。 -/
def overlappingPlan : Plan := ⟨12, [12], [⟨x, [12]⟩]⟩
#guard ((commit initial firstPlan true).bind fun s => commit s overlappingPlan true).isNone
/-- 他計画の予約 ID への計画変更も拒否する。 -/
def reservedMove : Plan := ⟨10, [10], [⟨{ x with key := linkedY.key }, [10]⟩]⟩
#guard (crossPlanWaiting.bind fun s => decideUpdate s reservedMove).map
  (fun s => updateError (commitUpdate s true)) == some (some .idConflict)
/-- 保存済み投稿は参照や本文を含めて変更できない。 -/
def changedSaved : Plan := ⟨5, [7, 8], [⟨{ x with content := .note 99 }, [7]⟩, ⟨movedY, [7, 8]⟩]⟩
#guard (waiting.bind fun s => decideUpdate s changedSaved).map (fun s => updateError (commitUpdate s true)) ==
  some (some .savedChanged)

/-- 個別 report の ack 後に別 report の書込みが失敗する例。 -/
def separatePlan : Plan := ⟨7, [7, 8], [⟨x, [7]⟩, ⟨y, [8]⟩]⟩
/-- report 7 を ack してから report 8 の書込みエラーを受ける。 -/
def ackedWaiting := (commit initial separatePlan true).map (fun s => write s 7 x.key true) |>.bind
  (fun s => acknowledge s 7) |>.bind (fun s => reportFailure s ⟨7, y.key, .archived⟩)
/-- 既に ack した report の対象を増やす判断は拒否する。 -/
def ackedChangedPlan : Plan := ⟨7, [7, 8], [⟨x, [7]⟩, ⟨movedY, [8]⟩,
  ⟨⟨⟨3, 3⟩, .assistant, .note 30, none⟩, [7]⟩]⟩
#guard (ackedWaiting.bind fun s => decideUpdate s ackedChangedPlan).map
  (fun s => updateError (commitUpdate s true)) == some (some .acknowledgedChanged)

#print axioms ackNeedsEvidence
#print axioms ackTargetsConfirmed
#print axioms confirmMonotone
#print axioms unplannedNoAck

end OperatorAgent.AssistantIngest.Checks
