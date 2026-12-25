import Lean
import «core».src.notes.Contract

/-! #1350 の固定操作列。TS と別々に実行し、同じ論理 ID・観測項目を比べる。 -/
namespace WorkspaceNotesContractChecks
open Lean WorkspaceNotesContract

/-- [仮置き・比較の表示] 業務上の結果と、比較対象外の入力を区別する。 -/
def outcomeJson (outcome : Outcome) : Json :=
  toJson (match outcome with
    | .accepted => "accepted"
    | .rejected => "rejected"
    | .outsideScope => "outsideScope")

/-- [仮置き・比較の表示] memo の ID・本文・archive 状態を残す。日時だけ落とす。 -/
def memoJson (memo : Memo) : Json := Json.mkObj [
  ("id", toJson memo.id), ("body", toJson memo.body), ("archived", toJson memo.archived)]

/-- [仮置き・比較の表示] read の note と memo。日時だけ落とす。 -/
def readJson (view : Option ReadView) : Json :=
  match view with
  | none => Json.null
  | some result => Json.mkObj [
      ("note", Json.mkObj [("id", toJson result.note.id),
        ("summary", toJson result.note.summary), ("archived", toJson result.note.archived)]),
      ("memos", toJson (result.memos.map memoJson))]

/-- [仮置き・比較の表示] 件数、note ID、summary、archive、preview を保持する。 -/
def pageJson (page : Page) : Json := Json.mkObj [
  ("total", toJson page.total),
  ("items", toJson (page.items.map fun item => Json.mkObj [
    ("id", toJson item.id), ("summary", toJson item.summary),
    ("archived", toJson item.archived), ("latestMemoPreview", toJson item.latestMemoPreview)]))]

/-- [仮置き・比較の表示] 作成した note の返却値。 -/
def createdJson (result : Update) : Json :=
  match result.state.notes.head? with
  | none => Json.mkObj [("outcome", outcomeJson result.outcome), ("noteId", Json.null), ("summary", Json.null)]
  | some note => Json.mkObj [("outcome", outcomeJson result.outcome),
      ("noteId", toJson note.id), ("summary", toJson note.summary)]

/-- [仮置き・比較の表示] CLI の追記が返す memo。 -/
def pushedCliJson (result : Update) : Json :=
  let memo := (result.state.notes.head?.bind fun note => note.memos.reverse.head?)
  Json.mkObj [("outcome", outcomeJson result.outcome),
    ("memo", memo.map memoJson |>.getD Json.null)]

/-- [仮置き・比較の表示] tool の追記が返す note ID と memo ID。 -/
def pushedToolJson (result : Update) : Json :=
  let note := result.state.notes.head?
  let memo := note.bind fun entry => entry.memos.reverse.head?
  Json.mkObj [("outcome", outcomeJson result.outcome),
    ("noteId", note.map (toJson ∘ Note.id) |>.getD Json.null),
    ("memoId", memo.map (toJson ∘ Memo.id) |>.getD Json.null)]

/-- [仮置き・比較の表示] archive／復元の結果。 -/
def updateJson (result : Update) : Json := Json.mkObj [("outcome", outcomeJson result.outcome)]

/-- [仮置き・比較の表示] 比較の順番と観測項目を対応づける。 -/
def event (name : String) (value : Json) : Json :=
  Json.mkObj [("step", toJson name), ("value", value)]

/-- [仮置き・固定入力] 1 note・2 memo の逐次操作列。
N/M1/M2 はそれぞれ異なる外部生成 ID の論理名。短い ASCII 本文のみであり、
この値を固定してから TS を実行する。 -/
def trace : List Json :=
  let initial : State := {}
  let badSummary := create initial "unused" " "
  let created := create badSummary.state "N" "Investigation"
  let badMemo := push created.state "N" "unused" " "
  let first := push badMemo.state "N" "M1" "A"
  let second := push first.state "N" "M2" "B"
  let memoArchived := archiveMemo second.state "N" "M2" true
  let noteArchived := archiveNote memoArchived.state "N" true
  let noteRestored := archiveNote noteArchived.state "N" false
  let memoRestored := archiveMemo noteRestored.state "N" "M2" false
  [event "empty-summary" (Json.mkObj [("outcome", outcomeJson badSummary.outcome),
      ("list", pageJson (list badSummary.state false))]),
   event "create-tool" (createdJson created),
   event "empty-memo" (Json.mkObj [("outcome", outcomeJson badMemo.outcome),
      ("read", readJson (read badMemo.state "N" false .latest))]),
   event "push-cli" (pushedCliJson first),
   event "push-tool" (pushedToolJson second),
   event "latest-cli" (readJson (read second.state "N" false .latest)),
   event "list-tool" (pageJson (list second.state false)),
   event "archive-memo-cli" (updateJson memoArchived),
   event "latest-after-memo-tool" (readJson (read memoArchived.state "N" false .latest)),
   event "history-active-cli" (readJson (read memoArchived.state "N" false (.history 0 20))),
   event "history-all-tool" (readJson (read memoArchived.state "N" true (.history 0 20))),
   event "history-page-cli" (readJson (read memoArchived.state "N" true (.history 1 1))),
   event "list-after-memo-tool" (pageJson (list memoArchived.state true)),
   event "archive-note-tool" (updateJson noteArchived),
   event "list-hidden-cli" (pageJson (list noteArchived.state false)),
   event "list-included-tool" (pageJson (list noteArchived.state true)),
   event "read-archived-cli" (readJson (read noteArchived.state "N" false .latest)),
   event "restore-note-cli" (updateJson noteRestored),
   event "restore-memo-tool" (updateJson memoRestored),
   event "latest-restored-cli" (readJson (read memoRestored.state "N" false .latest)),
   event "list-restored-tool" (pageJson (list memoRestored.state false)),
   event "history-restored-tool" (readJson (read memoRestored.state "N" false (.history 0 20)))]

-- モデル内部の局所検査。TS の実行結果ではない。
#guard (create {} "unused" " ").outcome == .rejected
#guard (push ⟨[⟨"N", "Investigation", false, []⟩]⟩ "N" "unused" " ").outcome == .rejected
#guard trace.length == 22

-- 比較時にこの JSON を TS の独立した観測と突き合わせる。
#eval IO.println ("NOTES_LEAN_TRACE=" ++ (toJson trace).compress)

end WorkspaceNotesContractChecks
