import «core».src.profile.Contract

/-! #1351 の最初の縦の例。公開 TS API は同じ fixture を別に実行する。
固定前提と射影: https://github.com/otolab/agents-ensemble/issues/1351#issuecomment-7907390545
失敗例の固定: https://github.com/otolab/agents-ensemble/issues/1351#issuecomment-7907544589
Lean の期待値は TS の実行結果から作らない。 -/
namespace ProfileLoadingContractChecks
open ProfileLoadingContract

/-- [仮置き・fixture] TS fixture と対応する仮想 root。 -/
def roots : Roots := ⟨"/fixture/repo/.ensemble/teams", "/fixture/user/teams",
  "/fixture/bundled", "/fixture/repo/profiles"⟩

/-- [仮置き・fixture] project profile の YAML。TS 側にも同じ文字列を置く。 -/
def projectYaml : String :=
  "workers:\n  - name: project-worker\n    kind: implementer\n  - helper\nagents:\n  implementer:\n    promptFile: role.prompt.yaml\nmaterials:\n  - id: notes\n    file: material.md\n    kinds: [implementer]\n"

/-- [仮置き・fixture] 同名 user profile の YAML。 -/
def userYaml : String :=
  "workers:\n  - name: user-worker\n    kind: reviewer\n  - helper\nagents:\n  reviewer:\n    promptFile: role.prompt.yaml\nmaterials:\n  - id: notes\n    file: material.md\n    kinds: [reviewer]\n"

/-- [仮置き・fixture] project profile の kinds だけを未知の kind に変えた YAML。 -/
def invalidKindsYaml : String :=
  "workers:\n  - name: project-worker\n    kind: implementer\n  - helper\nagents:\n  implementer:\n    promptFile: role.prompt.yaml\nmaterials:\n  - id: notes\n    file: material.md\n    kinds: [unknown-kind]\n"

/-- [仮置き・fixture] profile YAML の parse 結果。対象外の文は `none`。
無効な kinds もその値を返し、検証は decoder でなくモデルが行う。
YAML parser を再現したのではなく、実ファイルと対にした外部条件である。 -/
def decodeProfile (source : String) : Option ProfileInput :=
  if source == projectYaml || source == invalidKindsYaml then some {
    workers := [.named "project-worker" "implementer", .shorthand "helper"]
    agents := [⟨"implementer", "role.prompt.yaml"⟩]
    materials := [⟨"notes", "material.md",
      some [if source == invalidKindsYaml then "unknown-kind" else "implementer"]⟩]
  } else if source == userYaml then some {
    workers := [.named "user-worker" "reviewer", .shorthand "helper"]
    agents := [⟨"reviewer", "role.prompt.yaml"⟩]
    materials := [⟨"notes", "material.md", some ["reviewer"]⟩]
  } else none

/-- [仮置き・fixture] prompt YAML の parse 結果。未知の文は `none`。 -/
def decodePrompt (source : String) : Option (List String) :=
  if source == "instructions:\n  - project prompt\n" then some ["project prompt"]
  else if source == "instructions:\n  - user prompt\n" then some ["user prompt"]
  else if source == "instructions:\n  - changed prompt\n" then some ["changed prompt"]
  else none

/-- [仮置き・fixture] 固定されたファイル群。`projectPresent` は project の
profile.yaml だけの有無、`changed` は project の参照ファイル2件の内容を変える。
選択されたディレクトリや展開済み値は入力として与えない。 -/
def files (projectPresent changed : Bool) (path : String) : Option String :=
  let project := "/fixture/repo/.ensemble/teams/demo"
  let user := "/fixture/user/teams/demo"
  if path == childPath project "profile.yaml" && projectPresent then some projectYaml
  else if path == childPath user "profile.yaml" then some userYaml
  else if path == childPath project "role.prompt.yaml" then
    some (if changed then "instructions:\n  - changed prompt\n" else "instructions:\n  - project prompt\n")
  else if path == childPath project "material.md" then
    some (if changed then "changed material" else "project material")
  else if path == childPath user "role.prompt.yaml" then some "instructions:\n  - user prompt\n"
  else if path == childPath user "material.md" then some "user material"
  else none

/-- [仮置き・fixture] fs と2つの decoder を独立した入力条件として渡す。 -/
def fixture (projectPresent changed : Bool) : Environment :=
  ⟨roots, files projectPresent changed, decodeProfile, decodePrompt⟩

/-- [仮置き・fixture] project の YAML だけ kinds 不正にする。参照先は両方存在する。 -/
def invalidKindsFixture : Environment :=
  ⟨roots, fun path =>
    if path == "/fixture/repo/.ensemble/teams/demo/profile.yaml" then some invalidKindsYaml
    else files true false path, decodeProfile, decodePrompt⟩

/-- [仮置き・fixture] 正常な project から指定の参照ファイル1件だけを欠く。 -/
def missingFixture (file : String) : Environment :=
  let missing := childPath "/fixture/repo/.ensemble/teams/demo" file
  ⟨roots, fun path => if path == missing then none else files true false path,
    decodeProfile, decodePrompt⟩

/-- [仮置き・fixture] CLI の demo と異なる env 参照。config は未指定。 -/
def refs : References := ⟨some "demo", some "other-team", none⟩

/-- [仮置き・期待射影] project が勝つ場合。TS 観測前に固定する。 -/
def projectExpected : Projection := {
  path := "/fixture/repo/.ensemble/teams/demo/profile.yaml"
  workers := [⟨"project-worker", "implementer"⟩, ⟨"helper", "helper"⟩]
  agents := [⟨"implementer", ["project prompt"]⟩]
  materials := [⟨"notes", "project material", some ["implementer"]⟩]
}

/-- [仮置き・期待射影] project の profile.yaml がない場合。 -/
def userExpected : Projection := {
  path := "/fixture/user/teams/demo/profile.yaml"
  workers := [⟨"user-worker", "reviewer"⟩, ⟨"helper", "helper"⟩]
  agents := [⟨"reviewer", ["user prompt"]⟩]
  materials := [⟨"notes", "user material", some ["reviewer"]⟩]
}

/-- [仮置き・期待射影] project の参照ファイルの本文だけを変えた場合。 -/
def changedExpected : Projection := {
  projectExpected with
  agents := [⟨"implementer", ["changed prompt"]⟩]
  materials := [⟨"notes", "changed material", some ["implementer"]⟩]
}

/-- [仮置き・検査] 成功した射影だけを期待射影と比べる。失敗は一致にしない。 -/
def matchesExpected (result : Except Failure Projection) (expected : Projection) : Bool :=
  match result with
  | .ok actual => actual == expected
  | .error _ => false

#guard matchesExpected (load (fixture true false) refs) projectExpected
#guard matchesExpected (load (fixture false false) refs) userExpected
#guard matchesExpected (load (fixture true true) refs) changedExpected

-- winner の変更、および prompt / material の本文変更が別々の射影に現れる。
#guard projectExpected.path != userExpected.path
#guard projectExpected.workers != userExpected.workers
#guard projectExpected.agents != userExpected.agents
#guard projectExpected.materials != userExpected.materials
#guard projectExpected.agents != changedExpected.agents
#guard projectExpected.materials != changedExpected.materials
#guard projectExpected.workers == changedExpected.workers
#guard projectExpected.path == changedExpected.path

#eval [("project", load (fixture true false) refs),
  ("user", load (fixture false false) refs),
  ("changed", load (fixture true true) refs)]

/-- [仮置き・検査] 失敗の分類を比べる。成功や別の分類は一致にしない。 -/
def matchesFailure (result : Except Failure Projection) (expected : Failure) : Bool :=
  match result with
  | .error actual => actual == expected
  | .ok _ => false

#guard matchesFailure (load invalidKindsFixture refs) .invalidDefinition
#guard matchesFailure (load (missingFixture "role.prompt.yaml") refs) .missingPrompt
#guard matchesFailure (load (missingFixture "material.md") refs) .missingMaterial
#guard !matchesFailure (load (fixture true false) refs) .invalidDefinition
#guard !matchesFailure (load (missingFixture "role.prompt.yaml") refs) .missingMaterial
#guard !matchesFailure (load (missingFixture "material.md") refs) .missingPrompt

#eval [("invalidKinds", load invalidKindsFixture refs),
  ("missingPrompt", load (missingFixture "role.prompt.yaml") refs),
  ("missingMaterial", load (missingFixture "material.md") refs)]

end ProfileLoadingContractChecks
