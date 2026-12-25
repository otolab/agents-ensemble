import «core».src.representation.Contract

/-! #1349 の固定済み有限シナリオ。TS とは別に実行し、出力を手で照合する。
https://github.com/otolab/agents-ensemble/issues/1349#issuecomment-7907367740 -/
namespace SessionLogRepresentationContractChecks
open SessionLogRepresentationContract

/-- [仮置き・入力] 異なる message を持つ二つの warning。 -/
def warningA : Event := .warning "disk-A"
/-- [仮置き・入力] callback が payload を区別するかを見る二つ目の warning。 -/
def warningB : Event := .warning "disk-B"
/-- [仮置き・入力] formatter に渡す permission の一例。 -/
def permissionA : Event := .permissionPending ⟨"perm-3", "worker-uuid", "implementer", "Shell", "pnpm test"⟩
/-- [仮置き・入力] workerLabel と command 等を変えた二つ目の permission。 -/
def permissionB : Event := .permissionPending ⟨"perm-4", "worker-2", "reviewer", "Shell", "git status"⟩

/-- [仮置き・外部応答] 固定した代表 callback の戻り値。
permission の二文字列は外部 formatter 応答として与えるもので、Lean は内部を検証しない。
元: session-log-representation.ts の登録・renderer 型と formatter 呼出し。 -/
def response (renderer : RendererId) (event : Event) : Option String :=
  match renderer, event with
  | "A", .warning message => some ("A:" ++ message)
  | "B", .warning message => some ("B:" ++ message)
  | "none", _ => none
  | "empty", _ => some ""
  | "permission", .permissionPending payload =>
      if payload == ⟨"perm-3", "worker-uuid", "implementer", "Shell", "pnpm test"⟩ then
        some "permission.pending worker=implementer tool=Shell cmd=\"pnpm test\" id=perm-3"
      else if payload == ⟨"perm-4", "worker-2", "reviewer", "Shell", "git status"⟩ then
        some "permission.pending worker=reviewer tool=Shell cmd=\"git status\" id=perm-4"
      else none
  | _, _ => none

/-- [仮置き・操作列] A に A renderer を登録した後の状態。 -/
def aA : Registry := register create .warning "A"
/-- [仮置き・操作列] A の同じ型を B renderer で置き換えた状態。 -/
def aB : Registry := register aA .warning "B"
/-- [仮置き・操作列] 独立 B に A renderer を登録した状態。 -/
def bA : Registry := register create .warning "A"
/-- [仮置き・操作列] 既定 registry の warning への登録後。permission は保持する。 -/
def defaultA : Registry := register (defaultRegistry "permission") .warning "A"
/-- [仮置き・操作列] A に none を返す callback を登録した状態。 -/
def aNone : Registry := register aB .warning "none"
/-- [仮置き・操作列] A に空文字列を返す callback を登録した状態。 -/
def aEmpty : Registry := register aNone .warning "empty"

/-- [仮置き・有限検査] 固定した操作列の各 render と callback 呼出し。
各 ID は TS 観測と対応する。既定 permission の call はモデル内の記録であり、
TS 側の内蔵 callback 呼出し履歴を観測したことにはしない。 -/
def cases : List (String × Resolution) := [
  ("a-absent-warning", render create response warningA),
  ("a-absent-permission", render create response permissionA),
  ("default-absent-warning", render (defaultRegistry "permission") response warningA),
  ("default-permission-p1", render (defaultRegistry "permission") response permissionA),
  ("default-permission-p2", render (defaultRegistry "permission") response permissionB),
  ("a-alpha-a", render aA response warningA),
  ("a-alpha-b", render aA response warningB),
  ("a-alpha-other", render aA response permissionA),
  ("b-empty-after-a", render create response warningA),
  ("a-replaced-b", render aB response warningA),
  ("default-wrapper-warning", render defaultA response warningA),
  ("default-instance-warning", render defaultA response warningB),
  ("b-empty-after-default", render create response warningA),
  ("a-unaffected-by-default", render aB response warningA),
  ("b-registered-alpha", render bA response warningB),
  ("a-unaffected-by-b", render aB response warningB),
  ("a-callback-undefined", render aNone response warningA),
  ("a-callback-empty", render aEmpty response warningA)]

#eval cases

-- 設計の未登録時の約束と、登録済みの具体 callback 応答を別々に調べる。
#guard (render create response warningA).output == none
#guard (render aA response warningA).output == response "A" warningA
#guard (render aA response warningB).output == response "A" warningB
#guard (render aA response permissionA).output == none
#guard (render aB response warningA).output == response "B" warningA

-- 戻り値が同じ none でも、未登録と登録済み callback の呼出しは区別できる。
#guard (render create response warningA).output == (render aNone response warningA).output
#guard (render create response warningA).call == none
#guard (render aNone response warningA).call == some ("none", warningA)
#guard (render aEmpty response warningA).output == some ""
#guard (render aEmpty response warningA).output != (render aNone response warningA).output
#guard (render aEmpty response warningA).call == some ("empty", warningA)

-- 差を潰す比較器でないことの局所的な感度確認。製品全体の mutation 検査ではない。
#guard (render aA response warningA).output != (render aA response warningB).output
#guard (render aA response warningA).call != (render aB response warningA).call
#guard (render aA response warningA).call != (render aA response warningB).call
#guard (render aNone response warningA) != (render create response warningA)

end SessionLogRepresentationContractChecks
