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

## 性質とテスト・実装の対応を辿るための記録

以下のテストは `packages/core/src/escalation/yes-no-assent.test.ts`、参照時点は
初版コミット `4861afbb`。名前は Vitest の describe / it 名で示す。
テストは `yes-no-assent.ts` の関数を直接 import し、`index.ts` の再 export
経由では呼ばない。このファイルに mock はないが、分岐への到達やテストの
有効性は検証していない。各テストは戻り値のみを assert し、どの内部処理が
実行されたかを観測しない。公開関数と Lean の対応は以下の**対応候補**であり、
実装上の分岐・処理との静的対応は後続のコード読解で記入する。

- **肯定・否定・不明**: 公開 `parseYesNoAssent` ↔ `interpretAssent`。
  `parseYesNoAssent / parses %j as %s` は、肯定 6 件（`y`、`Yes`、`OK.`、
  `okです。`、`はい`、`了解しました`）、否定 5 件（`n`、`Nope`、`no thanks`、
  `いいえ`、`許可しません`）、不明 3 件（`maybe`、`I will think about it`、
  `どちらとも言えません`）について、それぞれ指定された結果との `toBe` を行う。
  入力全般での分類、正規化、競合する手掛かりは検査していない。実装上の
  分岐・処理: **未確認**。
- **選択 ID の取得**: 公開 `parseChoiceSelection` ↔ `interpretChoice` と
  `selectedId`。`parseChoiceSelection / resolves %j to %s` は、固定の
  A/Ship now・B/Wait for review・C/Cancel の 3 選択肢について、`B`、`2`、
  `wait for review`、`Wait for review.` の各回答で `B` を `toBe` で確認する。
  結果が同じ B なので、どの内部方式で決まったかや異なる選択肢への一般性は
  それだけでは分からない。実装上の分岐・処理: **未確認**。
- **不一致**: 公開 `parseChoiceSelection` ↔ `interpretChoice` の `noMatch`。
  上記 `resolves %j to %s` は、同じ 3 選択肢と `unknown` に対して
  `undefined` を `toBe` で確認する。この 1 例だけでは任意の不一致に対する
  性質も、内部で不一致として判定されたかも分からない。実装上の分岐・処理:
  **未確認**。
- **曖昧なラベル**: 公開 `parseChoiceSelection` ↔ `interpretChoice` の
  `ambiguousLabel`。`parseChoiceSelection / does not guess when multiple
  options share a label` は、A と B のラベルがともに `Keep` の選択肢に対し、
  回答 `Keep` の戻り値が `undefined` であることだけを確認する。他の回答・
  組合せや優先順位は検査していない。実装上の分岐・処理: **未確認**。
- **曖昧な ID**: 公開 `parseChoiceSelection` ↔ `interpretChoice` の
  `ambiguousId`。`parseChoiceSelection / does not guess when normalized
  option ids are ambiguous` は、ID が `A` と `a.` の 2 選択肢に回答 `A` を
  与え、戻り値が `undefined` であることだけを確認する。正規化処理を直接
  観測しておらず、別の処理による同じ結果も排除していない。実装上の
  分岐・処理: **未確認**。

各対応候補は、生入力の分類を別途与えるという仮定の下でのみ読める。
Lean の `ContractChecks.lean` は仮の手掛かりによるモデル内の分岐確認であり、
上記の TS テストとの直接比較やテスト自体の有効性検証ではない。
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
