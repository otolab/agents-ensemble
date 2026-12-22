/-!
# profile の静的読み込み：最初の縦のスライス（#1351）

[仮置き・境界] `packages/core/src/profile/` を対象単位とし、公開 `loadProfile` の
名前による選択、部分的な定義検証、選択したディレクトリからの参照展開、結果の
射影をつなぐ。同期 TS コアは公開されていない。比較は固定した fs 等の下で公開
非同期 API を実行する有限例であり、直接の同期コア照合でも全域の適合でもない。

[入力の限定] ASCII 英数字・`-`・`_` だけからなる名前（`default` を除く）、
CLI/env/config の文字列と4つの root を受ける。外部の decoder が表現できるのは workers・agents・
materials だけを持つ profile、kind shorthand または name/kind の worker、promptFile
だけを持つ agent、file と任意の kinds を持つ material である。これ以外の欄・形は
外部 decoder が `none` とし、成功とは扱わない。JSON/YAML の不正な値の全域は含めない。

[外部条件] fs の path→内容、profile YAML と prompt YAML の decode 結果を受ける。
探索で `readFile` が `some` となることを存在の代用とするため、存在するが読めない
path や directory は表現しない。選択済みの team や展開済み profile は受け取らない。
root と path 結合は今回の POSIX 単純パスに限定し、実 OS の正規化・絶対参照・symlink
は未記述。env/config の取得・merge、YAML・modular-prompt parser の内部、読み取り
失敗の詳細も未記述。

[初回では未記述] 未指定時の bundled default、`default` alias、path-like ref、一覧、
meta/modes、conductor、modelTag、workspace と起動可否、inline prompt/material、空
promptFile、material id の省略、その他スキーマ、prompt compile、ACP spawn、実起動、
material の kind 別絞込み。後者は `loadProfile` の後の `filterMaterialsForKind` であり、
ここでは展開結果に kinds を残すだけ。worker に同名 agent が存在することは要求しない。
複数 material の並行読取や同時失敗の順序も未記述。空白正規化は ASCII だけで、JS の
Unicode trim との一般一致は主張しない。未記述は将来も書かないという決定ではない。

`default` と workspace `.cache` の文書・実装の差はこのスライスでは裁定も実行もせず、
https://github.com/otolab/agents-ensemble/issues/1351#issuecomment-7907319838
https://github.com/otolab/agents-ensemble/issues/1351#issuecomment-7907344011
に静的な候補として残す。各定義の印は設計の出典と仮置きの由来を区別する。
-/
namespace ProfileLoadingContract

/-- [仮置き・入力表現] 参照選択に届いた CLI・env・merge 済み config の値。
元: `packages/core/src/profile/load-profile.ts` / `resolveProfileRef` と
`packages/core/src/config/resolve-settings.ts` / `resolveProfileDefaultRef`。 -/
structure References where
  cli : Option String := none
  env : Option String := none
  config : Option String := none
  deriving BEq, Repr

/-- [仮置き・入力表現] 4層の探索 root。元: `team-profile-resolution.ts` /
`teamProfileRoots`。root の実際の取得と OS のパス規則は外側に置く。 -/
structure Roots where
  project : String
  user : String
  bundled : String
  legacy : String
  deriving BEq, Repr

/-- [仮置き・入力表現] 今回の worker の表現。元: `types.ts` /
`ProfileWorkerRef`, `normalizeProfileWorker`。その他の欄は表現しない。 -/
inductive WorkerInput where
  | shorthand (kind : String)
  | named (name kind : String)
  deriving BEq, Repr

/-- [仮置き・入力表現] promptFile を持つ agent。元: `types.ts` / `AgentDefinition`。
inline と両方省略の形は初回の decoder の領域外。 -/
structure AgentInput where
  kind : String
  promptFile : String
  deriving BEq, Repr

/-- [仮置き・入力表現] file と明示 id を持つ material。
元: `types.ts` / `ProfileMaterial`。content inline や id 省略は領域外。 -/
structure MaterialInput where
  id : String
  file : String
  kinds : Option (List String) := none
  deriving BEq, Repr

/-- [仮置き・入力表現] 初回に扱う構造だけを含む decoded profile。
元: `types.ts` / `Profile` と `load-profile.ts` / `parseProfile`。
他フィールドを取り除いて成功にしないことは decoder の外部条件である。 -/
structure ProfileInput where
  workers : List WorkerInput
  agents : List AgentInput
  materials : List MaterialInput
  deriving BEq, Repr

/-- [仮置き・出力射影] worker の name と kind。元: `types.ts` /
`normalizeProfileWorker`。他の worker 欄は入力領域に含まない。 -/
structure Worker where
  name : String
  kind : String
  deriving BEq, Repr

/-- [仮置き・出力射影] agent kind と prompt の instructions 文字列。
元: `load-profile.ts` / `resolveAgent`。prompt の他の section は領域外。 -/
structure Agent where
  kind : String
  instructions : List String
  deriving BEq, Repr

/-- [仮置き・出力射影] 読み込んだ material 本文と対象 kind。
元: `load-profile.ts` / `resolveMaterial`。title は比較しない。 -/
structure Material where
  id : String
  content : String
  kinds : Option (List String)
  deriving BEq, Repr

/-- [仮置き・出力射影] 選択した path と、その profile の展開結果。
元: `load-profile.ts` / `loadProfile`, `resolveProfile`。
agent の順序は fixture の1件に限って比較する。 -/
structure Projection where
  path : String
  workers : List Worker
  agents : List Agent
  materials : List Material
  deriving BEq, Repr

/-- [仮置き・外部条件] 同じ path に対するファイル内容と部分 decoder。
元: `team-profile-resolution.ts` / `resolveTeamProfilePath`,
`load-profile.ts` / `loadProfileFromFile`, `resolveAgent`, `resolveMaterial`。
`none` の decode は不正 YAML と決めつけず、今回の表現外として扱う。 -/
structure Environment where
  roots : Roots
  readFile : String → Option String
  decodeProfile : String → Option ProfileInput
  decodePrompt : String → Option (List String)

/-- [仮置き・失敗の射影] 詳細な例外文字列は扱わず、未記述と拒否を区別する。
元: `load-profile.ts` / `parseProfile`, `loadProfileFromFile`, `resolveAgent`,
`resolveMaterial`。失敗の対応は Issue #1351 に記録した限定例だけである。 -/
inductive Failure where
  | outsideDomain | invalidDefinition | missingProfile | missingPrompt | missingMaterial
  deriving BEq, Repr

/-- [仮置き] 空白を除いた空文字は未指定。元: `config/resolve-settings.ts` /
`trimString`。比較のため ASCII の trim のみを採り、Unicode は未記述。 -/
def normalizedRef (value : Option String) : Option String :=
  value.bind fun text =>
    let trimmed := text.trimAscii.toString
    if trimmed.isEmpty then none else some trimmed

/-- [設計と仮置き] CLI > env > config の順は `docs/settings.md` の profile 設定と
`load-profile.test.ts` の `resolveProfileRef` の各 description が出典。各値の
ASCII trim は `normalizedRef` の仮置き。未指定時の bundled default は扱わない。 -/
def selectReference (refs : References) : Option String :=
  match normalizedRef refs.cli with
  | some ref => some ref
  | none => match normalizedRef refs.env with
    | some ref => some ref
    | none => normalizedRef refs.config

/-- [仮置き] 今回扱える通常の名前だけに限る。元: `team-profile-resolution.ts` /
`isPathLikeRef`, `normalizeTeamProfileName`。default と path-like ref は挙動を決めず
領域外にする。 -/
def supportedName (name : String) : Bool :=
  !name.isEmpty && name != "default" && name.toList.all fun c =>
    ('a' ≤ c && c ≤ 'z') || ('A' ≤ c && c ≤ 'Z') ||
      ('0' ≤ c && c ≤ '9') || c == '-' || c == '_'

/-- [仮置き・入力領域] 今回の参照ファイルは単純な相対ファイル名に限る。
元: `load-profile.ts` / `resolveProfileFilePath`。絶対 path や親ディレクトリを
ここで誤って同じものとして展開しないため、比較の外に出す。 -/
def supportedFileRef (ref : String) : Bool :=
  !ref.isEmpty && ref != "." && ref != ".." && !ref.contains '/' && !ref.contains '\\'

/-- [仮置き・path] 今回の単純な POSIX path の結合。
元: `team-profile-resolution.ts` / `resolveNamedTeamProfilePath` と
`load-profile.ts` / `resolveProfileFilePath`。絶対参照・正規化は扱わない。 -/
def childPath (dir name : String) : String := dir ++ "/" ++ name

/-- [設計と仮置き] project > user > bundled > legacy の探索順は
`docs/user-teams.md`「優先順」と ADR 0018 が出典。ファイルが存在する最初の
ディレクトリを選び、どれも存在しない場合に legacy の path を返すのは
`team-profile-resolution.ts` / `resolveNamedTeamProfilePath` 由来の仮置き。
選択したディレクトリは後の参照展開にそのまま使う。 -/
def selectDirectory (env : Environment) (name : String) : String :=
  let dirs := [childPath env.roots.project name, childPath env.roots.user name,
    childPath env.roots.bundled name, childPath env.roots.legacy name]
  (dirs.find? fun dir => (env.readFile (childPath dir "profile.yaml")).isSome).getD
    (childPath env.roots.legacy name)

/-- [仮置き] worker の shorthand 展開。元: `types.ts` / `normalizeProfileWorker`。
空の kind は拒否する。その他の不正な JS 値は入力型の外。 -/
def normalizeWorker : WorkerInput → Except Failure Worker
  | .shorthand kind =>
      if kind.isEmpty then .error .invalidDefinition else .ok ⟨kind, kind⟩
  | .named name kind =>
      if kind.isEmpty then .error .invalidDefinition else .ok ⟨name, kind⟩

/-- [仮置き] 文字列の重複検査。元: `types.ts` / `normalizeProfileWorkers` と
`load-profile.ts` / `parseProfile` の material kinds 検査。 -/
def unique (values : List String) : Bool := values.eraseDups.length == values.length

/-- [設計] material kinds は省略なら共通、指定時は非空・重複なしで、agent または
worker の kind に存在する。出典: `docs/user-teams.md`「最小例」。この関数は
検証だけで、kind による material の絞込みは行わない。 -/
def validMaterialKinds (workers : List Worker) (agents : List AgentInput)
    (material : MaterialInput) : Bool :=
  match material.kinds with
  | none => true
  | some kinds =>
      !kinds.isEmpty && unique kinds && kinds.all fun kind =>
        !kind.isEmpty && (workers.any (fun worker => worker.kind == kind) ||
          agents.any (fun agent => agent.kind == kind))

/-- [仮置き] 初回の入力領域内の検証。元: `load-profile.ts` / `parseProfile` と
`types.ts` / `normalizeProfileWorkers`。agent key の重複や空 promptFile は今回は
領域外とし、別の規則を捏造しない。worker kind と agent key の一致は要求しない。 -/
def validateProfile (profile : ProfileInput) : Except Failure (List Worker) := do
  if !unique (profile.agents.map (·.kind)) ||
      profile.agents.any (fun agent => !supportedFileRef agent.promptFile) ||
      profile.materials.any (fun material => !supportedFileRef material.file) then
    throw .outsideDomain
  let workers ← profile.workers.mapM normalizeWorker
  if !unique (workers.map (·.name)) then throw .invalidDefinition
  if !profile.materials.all (validMaterialKinds workers profile.agents) then
    throw .invalidDefinition
  pure workers

/-- [仮置き] 選択ディレクトリで promptFile を読み、外部 decoder に渡す。
元: `load-profile.ts` / `resolveAgent`, `readProfileFile`。 -/
def expandAgent (env : Environment) (dir : String) (agent : AgentInput) : Except Failure Agent := do
  let some source := env.readFile (childPath dir agent.promptFile)
    | throw .missingPrompt
  let some instructions := env.decodePrompt source
    | throw .outsideDomain
  pure ⟨agent.kind, instructions⟩

/-- [仮置き] 選択ディレクトリで material の file を読む。
元: `load-profile.ts` / `resolveMaterial`, `readProfileFile`。 -/
def expandMaterial (env : Environment) (dir : String)
    (material : MaterialInput) : Except Failure Material := do
  let some content := env.readFile (childPath dir material.file)
    | throw .missingMaterial
  pure ⟨material.id, content, material.kinds⟩

/-- [仮置き・主経路] 参照選択→探索→部分検証→参照展開→結果射影。
元: `load-profile.ts` / `loadProfile`, `loadProfileFromFile`, `parseProfile`,
`resolveProfile`。workspace を含む定義は decoder の領域外なので、実装の後段にある
workspace 存在検証を成功と仮定していない。失敗段階の対応は限定例だけである。 -/
def load (env : Environment) (refs : References) : Except Failure Projection := do
  let some name := selectReference refs | throw .outsideDomain
  if !supportedName name then throw .outsideDomain
  let dir := selectDirectory env name
  let path := childPath dir "profile.yaml"
  let some source := env.readFile path | throw .missingProfile
  let some profile := env.decodeProfile source | throw .outsideDomain
  let workers ← validateProfile profile
  let agents ← profile.agents.mapM (expandAgent env dir)
  let materials ← profile.materials.mapM (expandMaterial env dir)
  pure ⟨path, workers, agents, materials⟩

end ProfileLoadingContract
