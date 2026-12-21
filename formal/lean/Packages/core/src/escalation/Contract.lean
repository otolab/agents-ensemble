/-! # 回答解釈の下部：既存の約束と未記述の前提

対象は `packages/core/src/escalation/index.ts` が再 export する
`parseYesNoAssent` と `parseChoiceSelection` の戻り値。配送、環境変数、
permission の最終決定、原文の保存、UI、永続化、同じ barrel の他 export は
この二関数の境界外である。上部との対応・置き換えは未確認。

`docs/operator-input.md` の `submit(message)` と回答の意味付けは、ID・一意な
label・1 始まり番号に一意に解決できる回答を選び、それ以外を非選択とすること、
重複 label から推測しないこと、判定不能な yes/no を否定にせず `unclear` と
することを述べる。`yes-no-assent.ts` の二関数の docstring と元テストの
`does not guess when multiple options share a label`、`does not guess when
normalized option ids are ambiguous` も根拠である。
`parses %j as %s` / `resolves %j to %s` は具体例であり、一般規則の記述ではない。

このファイルは入力・結果だけで判定できる選択 ID の所属と空候補の制約、および
未決の意味関係を前提とする条件付きの約束を記す。意味関係は具体入力について
ここでは定義しない。結果から前提を選ぶものでも、外から分類した入力を与える
ことで実装との一致を検査したことにするものでもない。具体的な正規化、同一文字列の
一致性、語彙・語形、ID・label・番号の競合や優先順位、認識不能の判定と、
それらと意味関係の対応は未記述である。これらを製品が拒否する範囲、今後も
除外する範囲、または `unclear`・非選択と読み替えてはならない。

各意味関係の間の整合性も仮定しない。特に、ある入力について一意解決と曖昧な
label / ID の前提が同時に成り立つと、条件付き約束が競合する場合がある。
一方を優先する規則や、前提が重ならないという仮定は置かない。文書の
「一意に解決できる入力には `selectedChoice` を記録し、それ以外は回答全文を
保存して `selectedChoice` を付けない」を、この二関数の境界では一意解決の
有無に応じた選択・非選択として条件付きで記す。具体入力への前提の対応は未確立。

以前のテスト先行版とコード読解による現行挙動の記述・有限例は履歴として残る。
以前の進め方や [inq-3](https://github.com/otolab/agents-ensemble/issues/1311#issuecomment-7864590445)
は遡及して取り消さない。製品の受入範囲の上限は決めない。旧検査の個別移行は
`ContractChecks.lean`、残す設計上の問いは `Bridges/EscalationAnswer.md` を参照。
-/
namespace EscalationAnswerContract

/-- yes/no の戻り値。`unclear` は Lean の未記述を意味しない。 -/
inductive Assent where
  | yes | no | unclear
  deriving DecidableEq, BEq, Repr

/-- 選択肢の ID と label。位置が異なる選択肢の ID が異なるとは仮定しない。 -/
structure Choice where
  id : String
  label : String
  deriving DecidableEq, BEq, Repr

/--
選択した ID が候補中に存在するか。非選択はこの制約に反しない。
ID の所属だけであり、重複する位置から一意に解決したことは示さない。
-/
def selectedIdInChoices (choices : List Choice) (result : Option String) : Bool :=
  match result with
  | none => true
  | some id => choices.any (fun choice => choice.id == id)

/-- 候補が空なら非選択か。回答の意味解釈は検査しない。 -/
def noSelectionForEmptyChoices (choices : List Choice) (result : Option String) : Bool :=
  !choices.isEmpty || result.isNone

/--
入力と結果だけで確認できる二つの選択制約。生回答の意味には依存しない。
個々の制約の有効性は実装との照合で別途確かめる必要がある。
-/
def choiceBoundary (choices : List Choice) (result : Option String) : Bool :=
  selectedIdInChoices choices result && noSelectionForEmptyChoices choices result

/--
`resolves` は回答・候補一覧・位置について、その位置に解決できるという未記述の
意味関係。戻り値は引数に含まない。指定位置だけが解決先であるという前提を述べる。
ID・label・番号やその競合から `resolves` をどう定めるかは記述していない。
-/
def uniquelyResolves (resolves : String → List Choice → Nat → Prop)
    (answer : String) (choices : List Choice) (index : Nat) : Prop :=
  index < choices.length ∧ resolves answer choices index ∧
    ∀ other, other < choices.length → resolves answer choices other → other = index

/--
異なる二位置に同じ label があり、その label が回答に一致するという前提。
`labelMatches` の具体的な意味は未記述。同じ文字列の反射性も仮定しない。
-/
def ambiguousLabel (labelMatches : String → String → Prop)
    (answer : String) (choices : List Choice) : Prop :=
  ∃ (i j : Nat) (first second : Choice),
    i ≠ j ∧ choices[i]? = some first ∧ choices[j]? = some second ∧
      first.label = second.label ∧ labelMatches answer first.label

/--
異なる二位置の ID が回答に一致するという前提。元の description の normalized
ID の曖昧さに対応するが、`idMatches` の正規化規則は未記述。
-/
def ambiguousIds (idMatches : String → String → Prop)
    (answer : String) (choices : List Choice) : Prop :=
  ∃ (i j : Nat) (first second : Choice),
    i ≠ j ∧ choices[i]? = some first ∧ choices[j]? = some second ∧
      idMatches answer first.id ∧ idMatches answer second.id

/--
条件付きの選択の約束。一意な解決先があればその ID を返し、一意解決がなければ
非選択とし、曖昧な label または ID からは推測しない。根拠は上記の
`docs/operator-input.md` の約束と元テスト description である。三つの意味関係は
未記述で、関係間の整合・方式の優先順位も
仮定しない。前提が重なり結論が競合する場合の扱いは未裁定である。
この関係の型が通ることは、具体的な TS 入力に前提が成り立つ証拠ではない。
-/
def choiceMeaning (resolves : String → List Choice → Nat → Prop)
    (labelMatches idMatches : String → String → Prop)
    (answer : String) (choices : List Choice) (result : Option String) : Prop :=
  (∀ index choice, choices[index]? = some choice →
    uniquelyResolves resolves answer choices index → result = some choice.id) ∧
  (¬ (∃ index, uniquelyResolves resolves answer choices index) → result = none) ∧
  (ambiguousLabel labelMatches answer choices → result = none) ∧
  (ambiguousIds idMatches answer choices → result = none)

/--
判定不能な回答は `unclear` という条件付きの約束。`unrecognized` は戻り値に
依存しない未記述の意味関係であり、具体的な語彙・判定法を与えない。
任意の前提を与えて検査を通すことは、TS がこの約束を守る証拠にはならない。
-/
def assentMeaning (unrecognized : String → Prop) (answer : String) (result : Assent) : Prop :=
  unrecognized answer → result = .unclear

end EscalationAnswerContract
