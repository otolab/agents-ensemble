/-! # 回答解釈の下部：テストから起こした初版

対象は `packages/core/src/escalation/index.ts` が再 export する
`parseYesNoAssent` と `parseChoiceSelection`。入力文字列と選択肢から、
それぞれ yes/no/unclear、選択 ID または選択なしを得る境界である。
配送、環境変数、permission の最終決定、UI、永続化、同じ barrel の他の
export はモデル化しない。

**この版の根拠は実装読解ではなく既存テストである。** 各定義の docstring
に根拠と一般化を記す。テストは有限例を確認するだけで、一般化の証明では
ない。文字列を手掛かりへ分類する処理は、この版では与えない。下の関数は
分類が与えられた場合の部分モデルであり、生の文字列だけから TS の結果を
予測するものではない。未モデル化と、TS の `unclear` や `undefined` は
区別する。実装との静的対応、正規化・照合の意味、優先順位、一般化した
性質と境界外入力は未検証である。分類が複数に当てはまる場合や分類できない
場合は未モデル化とする。テストにない規則を補ったり、テストの期待値を
正解と決めたりしない。

上部には permission stall の流れ（`Ensemble/Flow/Properties.lean`）があるが、
この部分モデルと回答解釈の対応・置き換えは確認していない。上部と中間の
新規整備はこの初版の対象ではない。
-/
namespace EscalationAnswerContract

/-- 識別できた結果と、この版では何も決めない場合を区別する。 -/
inductive PartialResult (α : Type) where
  | known (value : α)
  | unmodeled
  deriving DecidableEq, BEq, Repr

/-- yes/no の解釈結果。`unclear` は未モデル化ではなく TS の結果である。 -/
inductive Assent where
  | yes | no | unclear
  deriving DecidableEq, BEq, Repr

/-- 選択肢の、テストが参照する ID とラベル。 -/
structure Choice where
  id : String
  label : String
  deriving DecidableEq, BEq, Repr

/--
回答について外部から与える手掛かり。分類方法そのものは未モデル化である。
複数の手掛かりが同時に成り立つ場合を潰さず保持する。
-/
structure AssentClues where
  positive : Bool
  negative : Bool
  unclear : Bool
  deriving DecidableEq, BEq, Repr

/--
手掛かりが一種類だけの回答を、その分類に対応する assent とする。

根拠: `packages/core/src/escalation/yes-no-assent.test.ts` の
`parseYesNoAssent / parses %j as %s`。肯定 6 例、否定 5 例、不明 3 例。
これらの例から分類全般への拡張は**仮説**であり、テストはその全域を
証明しない。どの文字列がどの手掛かりになるか、複数分類や手掛かりなしの
扱いは未検証で、後者二つはここでは未モデル化として返す。
-/
def interpretAssent (clues : String → AssentClues) (answer : String) : PartialResult Assent :=
  match clues answer with
  | ⟨true, false, false⟩ => .known .yes
  | ⟨false, true, false⟩ => .known .no
  | ⟨false, false, true⟩ => .known .unclear
  | _ => .unmodeled

/--
選択について外部から与える手掛かり。位置は Lean の 0 始まりである。
`id`、`position`、`label` は、その選択方式が適用されると判明した場合を
表す。他の方式と競合する場合の優先順位は含めない。
-/
inductive ChoiceClue where
  | id (index : Nat)
  | position (index : Nat)
  | label (index : Nat)
  | ambiguousId | ambiguousLabel | noMatch | unknown
  deriving DecidableEq, BEq, Repr

/--
指定された位置の選択肢の ID を返す。存在しない位置は未モデル化とする。

根拠: `yes-no-assent.test.ts` の `parseChoiceSelection / resolves %j to %s`。
同じ 3 選択肢に対し ID・番号・ラベルから B が返る例がある。任意の有効な
位置・選択肢について ID が返るとするのは**仮説**であり、有限例からの
証明ではない。番号文字列と 0 始まりの位置の対応は手掛かりの側に残す。
-/
def selectedId (choices : List Choice) (index : Nat) : PartialResult (Option String) :=
  match choices[index]? with
  | some choice => .known (some choice.id)
  | none => .unmodeled

/--
一つの選択方式が適用されるならその ID を返し、曖昧または不一致の手掛かり
なら選択なしとする。どの手掛かりが成り立つかは外部から与える。

根拠: `yes-no-assent.test.ts` の `resolves %j to %s`（ID、番号、ラベル、
不一致の例）、`does not guess when multiple options share a label`、
`does not guess when normalized option ids are ambiguous`。選択肢や入力
全般について曖昧な一致や不一致を選択なしとするのは**仮説**であり、
テストは全域を証明しない。正規化、各手掛かりの判定、複数方式が同時に
一致するときの優先順位、範囲外の位置は未モデル化である。
-/
def interpretChoice (clues : String → List Choice → ChoiceClue)
    (answer : String) (choices : List Choice) : PartialResult (Option String) :=
  match clues answer choices with
  | .id index | .position index | .label index => selectedId choices index
  | .ambiguousId | .ambiguousLabel | .noMatch => .known none
  | .unknown => .unmodeled

end EscalationAnswerContract
