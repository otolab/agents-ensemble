/-! # 回答解釈の下層：出典つきの約束と最初の仮置き

対象は `packages/core/src/escalation/index.ts` が再 export する
`parseYesNoAssent` と `parseChoiceSelection` の戻り値。配送、環境変数、
permission の最終決定、原文の保存、UI、永続化、同じ barrel の他 export は
この二関数の境界外である。上層との対応・置き換えは未確認。

`docs/operator-input.md` の `submit(message)` と回答の意味付けは、ID・一意な
label・1 始まり番号に一意に解決できる回答を選び、それ以外を非選択とすること、
重複 label から推測しないこと、判定不能な yes/no を否定にせず `unclear` と
することを述べる。`yes-no-assent.ts` の二関数の docstring と元テストの
`does not guess when multiple options share a label`、`does not guess when
normalized option ids are ambiguous` も根拠である。
`parses %j as %s` / `resolves %j to %s` は具体例であり、一般規則の記述ではない。

[設計] の条件付きの約束は #1324 から維持する。具体入力への橋として、末尾の
[仮置き] の計算を追加した。前後の ASCII 空白だけを除き、三方式の一致位置を
合併し、唯一の位置なら選択する。方式間の競合は非選択、assent は少数の完全一致語
以外を暫定的に `unclear` とする。正規化・番号の字句・競合・語彙は設計の確定では
ない。計算から一致関係を定めるのであって、TS の結果から前提を選ばない。

仮置きによる非選択や `unclear` は、設計が受け入れを保証しない領域の上限でも、
製品の拒否範囲でもない。NFKC・一般的な語形・Unicode 全域・特殊 JS 配列は
まだモデル化・照合していない。試行の根拠は Issue #1327 の合意と改訂済み
`describe-lower.md` であり、方法論本文の旧記述を正式改訂するものではない。

条件付き約束そのものには、各意味関係の整合性や優先順位を追加しない。
一意解決と曖昧な label / ID が重なれば結論が競合し得る。末尾の仮置きは
その約束を改変せず、具体的な関係を一つ試す。文書の
「一意に解決できる入力には `selectedChoice` を記録し、それ以外は回答全文を
保存して `selectedChoice` を付けない」を、この二関数の境界では一意解決の
有無に応じた選択・非選択として条件付きで記す。具体入力への前提の対応は、末尾の
仮置きとして試している段階であり、設計上の確定や一般的な充足は未確立。

以前のテスト先行版とコード読解による現行挙動の記述・有限例は履歴として残る。
以前の進め方や [inq-3](https://github.com/otolab/agents-ensemble/issues/1311#issuecomment-7864590445)
は遡及して取り消さない。製品の受入範囲の上限は決めない。旧検査の個別移行は
`ContractChecks.lean`、残す設計上の問いは `Bridges/EscalationAnswer.md` を参照。
-/
namespace EscalationAnswerContract

/-- [設計] `docs/operator-input.md:69` の yes/no の戻り値。`unclear` は未記述ではない。 -/
inductive Assent where
  | yes | no | unclear
  deriving DecidableEq, BEq, Repr

/-- [設計] `docs/operator-input.md:68` の候補の ID と label。ID の位置間一意性は仮定しない。 -/
structure Choice where
  id : String
  label : String
  deriving DecidableEq, BEq, Repr

/--
[設計] `docs/operator-input.md:68` の候補への解決から引き継ぐ ID 所属の直接制約。
選択した ID が候補中に存在するか。非選択はこの制約に反しない。
ID の所属だけであり、重複する位置から一意に解決したことは示さない。
-/
def selectedIdInChoices (choices : List Choice) (result : Option String) : Bool :=
  match result with
  | none => true
  | some id => choices.any (fun choice => choice.id == id)

/-- [設計] 同文書の候補への解決の帰結。空候補なら非選択か。意味解釈は検査しない。 -/
def noSelectionForEmptyChoices (choices : List Choice) (result : Option String) : Bool :=
  !choices.isEmpty || result.isNone

/--
[設計] 同文書に基づく直接制約の合成。空候補の制約は ID 所属の帰結であり、
独立した二保証とは数えない。生回答の意味には依存しない。
個々の制約の有効性は実装との照合で別途確かめる必要がある。
-/
def choiceBoundary (choices : List Choice) (result : Option String) : Bool :=
  selectedIdInChoices choices result && noSelectionForEmptyChoices choices result

/--
[設計] `docs/operator-input.md:68` の一意解決を位置で表す。
`resolves` は回答・候補一覧・位置について、その位置に解決できるという未記述の
意味関係。戻り値は引数に含まない。指定位置だけが解決先であるという前提を述べる。
ID・label・番号やその競合から `resolves` をどう定めるかは記述していない。
-/
def uniquelyResolves (resolves : String → List Choice → Nat → Prop)
    (answer : String) (choices : List Choice) (index : Nat) : Prop :=
  index < choices.length ∧ resolves answer choices index ∧
    ∀ other, other < choices.length → resolves answer choices other → other = index

/--
[設計] 同文書と `does not guess when multiple options share a label` の前提。
異なる二位置に同じ label があり、その label が回答に一致するという前提。
`labelMatches` の具体的な意味は未記述。同じ文字列の反射性も仮定しない。
-/
def ambiguousLabel (labelMatches : String → String → Prop)
    (answer : String) (choices : List Choice) : Prop :=
  ∃ (i j : Nat) (first second : Choice),
    i ≠ j ∧ choices[i]? = some first ∧ choices[j]? = some second ∧
      first.label = second.label ∧ labelMatches answer first.label

/--
[設計] `does not guess when normalized option ids are ambiguous` の前提。
異なる二位置の ID が回答に一致するという前提。元の description の normalized
ID の曖昧さに対応するが、`idMatches` の正規化規則は未記述。
-/
def ambiguousIds (idMatches : String → String → Prop)
    (answer : String) (choices : List Choice) : Prop :=
  ∃ (i j : Nat) (first second : Choice),
    i ≠ j ∧ choices[i]? = some first ∧ choices[j]? = some second ∧
      idMatches answer first.id ∧ idMatches answer second.id

/--
[設計] 条件付きの選択の約束。一意な解決先があればその ID を返し、一意解決がなければ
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
[設計] `docs/operator-input.md:69` と `parseYesNoAssent` docstring の約束。
判定不能な回答は `unclear` という条件付きの約束。`unrecognized` は戻り値に
依存しない未記述の意味関係であり、具体的な語彙・判定法を与えない。
任意の前提を与えて検査を通すことは、TS がこの約束を守る証拠にはならない。
-/
def assentMeaning (unrecognized : String → Prop) (answer : String) (result : Assent) : Prop :=
  unrecognized answer → result = .unclear

/--
[仮置き] 前後の ASCII 空白だけを除く。内部記号・大文字小文字・NFKC は変えない。
同じ文字列とみなす範囲の不足を TS と比べるために置く。由来は下記の記録を参照。
仮置き8定義の読み取り元・計画上の選択は `Bridges/EscalationAnswer.md` の「仮置きごとの由来」に記す。
-/
def trialNormalize (text : String) : String := text.trimAscii.toString

/-- [仮置き] 正規化後の完全一致。ID と label の一致関係を結果に依存せず具体化する。 -/
def trialMatches (answer value : String) : Bool :=
  trialNormalize answer == trialNormalize value

/--
[仮置き] 正の標準十進表記だけを番号とみなす。1始まりであることは設計
（`docs/operator-input.md:68`）、先頭ゼロ等の字句規則は仮置きである。
-/
def trialNumber (answer : String) (index : Nat) : Bool :=
  trialNormalize answer == toString (index + 1)

/--
[仮置き] 設計が挙げた ID・label・番号の三方式を優先順位なしで合併する。
異なる方式が異なる位置を指す場合を非選択にするための候補位置である。
-/
def trialPositions (answer : String) (choices : List Choice) : List Nat :=
  (choices.zipIdx.filter (fun (choice, index) =>
    trialMatches answer choice.id || trialMatches answer choice.label ||
      trialNumber answer index)).map Prod.snd

/--
[仮置き] `trialPositions` の所属を関係にしたもの。由来は同じ合併方式の選択にある。
`uniquelyResolves` / `choiceMeaning` に渡せる形だが、具体関係を渡した充足検査は未実施。
-/
def trialResolves (answer : String) (choices : List Choice) (index : Nat) : Prop :=
  index ∈ trialPositions answer choices

/--
[仮置き] 三方式全体で候補位置が一つだけなら元の ID、それ以外は非選択。
方式ごとの優先順位を持つ TS と比べ、設計で未決の可能性と仮置きの粗さを問いにする。
-/
def trialChoice (answer : String) (choices : List Choice) : Option String :=
  match trialPositions answer choices with
  | [index] => (choices[index]?).map Choice.id
  | _ => none

/--
[仮置き] 少数の明示語だけを完全一致で分類する。語彙は約束から導かれたものではない。
それ以外の `unclear` は暫定値で、製品の受入上限や判定不能の設計上の確定ではない。
-/
def trialAssent (answer : String) : Assent :=
  let text := trialNormalize answer
  if ["はい", "yes"].contains text then .yes
  else if ["いいえ", "no"].contains text then .no
  else .unclear

/--
[仮置き] `assentMeaning` へ渡す未知語の前提。明示語以外という暫定的な判定であり、
TS の結果から選ぶ前提ではない。`trialAssent` と同じ仮置きに依存する。
その語彙の外を前提にする記述上の選択であり、具体関係を渡した充足検査は未実施。
-/
def trialUnrecognized (answer : String) : Prop :=
  !["はい", "yes", "いいえ", "no"].contains (trialNormalize answer)

end EscalationAnswerContract
