/-! # 回答解釈の下部：テスト由来の版 1b

対象は `packages/core/src/escalation/index.ts` が再 export する
`parseYesNoAssent` と `parseChoiceSelection`。生の回答文字列と選択肢から、
それぞれ yes/no/unclear、選択 ID または選択なしを得る境界である。
配送、環境変数、permission の最終決定、UI、永続化、同じ barrel の他の
export はモデル化しない。

この版は既存テストから起こした**仮説**であり、実装を読んでいない。有限例は
一般化を証明せず、テストの期待値も正解とは決めない。版 1a は文字列の解釈を
外部 `clues` に渡していたため、生入力と結果を直接比べられなかった。版 1b は
同じ一本のモデルを改め、語彙・正規化・照合を内部で計算する。

比較可能な入力は、印字可能な ASCII と日本語のひらがな・カタカナ・漢字の
限定範囲（U+3040–30FF、U+4E00–9FFF）と句点 `。` でできた文字列である。これはモデルの
明示的な入力制約であって、TS が他の文字を受け付けないという意味ではない。
空白の除去、ASCII 小文字化、末尾の句点除去、および下記の語彙・照合規則は
テスト例を超える仮説であり、Unicode の完全な再現を意図しない。
範囲外の文字、無効な数値表記、異なる選択方式が競合する場合などは
`unmodeled` とし、TS の `unclear` や `undefined` と区別する。実装との静的
対応、一般化、正規化、各方式の優先順位は未検証である。

上部には permission stall の流れ（`Ensemble/Flow/Properties.lean`）があるが、
このモデルと回答解釈の対応・置き換えは確認していない。

## 性質とテスト・実装の対応を辿るための記録

テストは `packages/core/src/escalation/yes-no-assent.test.ts`、参照時点は
初版コミット `4861afbb`。名前は Vitest の describe / it 名で示す。
テストは `yes-no-assent.ts` を直接 import し、`index.ts` の再 export 経由
では呼ばない。このファイルに mock はない。戻り値のみを assert し、内部処理や
分岐への到達を観測しない。テスト自体の有効性も未検証である。
公開関数と Lean の対応は以下の**対応候補**であり、実装上の分岐・処理との
静的対応は、後続のコード読解で追記する。

- **肯定・否定・不明**: 公開 `parseYesNoAssent` ↔ `interpretAssent`、
  `normalize`、`positive`、`negative`。`parseYesNoAssent / parses %j as %s` は
  肯定 6 件（`y`、`Yes`、`OK.`、`okです。`、`はい`、`了解しました`）、
  否定 5 件（`n`、`Nope`、`no thanks`、`いいえ`、`許可しません`）、不明 3 件
  （`maybe`、`I will think about it`、`どちらとも言えません`）について、
  それぞれ期待結果との `toBe` を行う。入力全般での分類や正規化は検査して
  いない。実装上の分岐・処理: **未確認**。
- **選択 ID の取得**: 公開 `parseChoiceSelection` ↔ `interpretChoice`、
  `matchingPositions`、`numberPosition`、`resolveMatches`。`parseChoiceSelection /
  resolves %j to %s` は、固定の A/Ship now・B/Wait for review・C/Cancel の
  3 選択肢について、`B`、`2`、`wait for review`、`Wait for review.` の各回答で
  `B` を `toBe` で確認する。結果が同じ B なので、実際に通った内部方式や
  異なる選択肢への一般性はそれだけでは分からない。実装上の分岐・処理:
  **未確認**。
- **不一致**: 公開 `parseChoiceSelection` ↔ `interpretChoice`、`resolveMatches`。
  上記 `resolves %j to %s` は、同じ 3 選択肢と `unknown` に対して `undefined`
  を `toBe` で確認する。この 1 例だけでは任意の不一致に対する性質も、内部で
  不一致として判定されたかも分からない。実装上の分岐・処理: **未確認**。
- **曖昧なラベル**: 公開 `parseChoiceSelection` ↔ `matchingPositions` と
  `resolveMatches`。`parseChoiceSelection / does not guess when multiple options
  share a label` は、A と B のラベルがともに `Keep` の選択肢に回答 `Keep` を
  与え、戻り値が `undefined` であることだけを確認する。他の回答・組合せや
  優先順位は検査していない。実装上の分岐・処理: **未確認**。
- **曖昧な ID**: 公開 `parseChoiceSelection` ↔ `normalize`、`matchingPositions`、
  `resolveMatches`。`parseChoiceSelection / does not guess when normalized option
  ids are ambiguous` は、ID が `A` と `a.` の 2 選択肢に回答 `A` を与え、
  `undefined` を確認する。正規化自体は観測しておらず、別の処理による同じ
  結果も排除していない。実装上の分岐・処理: **未確認**。

`ContractChecks.lean` は生入力によるモデル内の有限例で、対応する例の一部は
上記 TS テストにもある。両方の実行は有限例の比較であり、全域の一致や
テスト自体の有効性を証明しない。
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

/-- 選択肢の ID とラベル。 -/
structure Choice where
  id : String
  label : String
  deriving DecidableEq, BEq, Repr

/-- 限定した文字範囲。変換できない文字を黙って通常の不一致にしない。 -/
def supportedChar (c : Char) : Bool :=
  let n := c.toNat
  (n >= 32 && n <= 126) || c == '。' || (n >= 0x3040 && n <= 0x30ff) ||
    (n >= 0x4e00 && n <= 0x9fff)

/--
比較用の仮説的な正規化。印字可能 ASCII と限定した日本語文字・句点だけを受け、
前後の ASCII 空白、末尾の `.`・`。` を除き、ASCII 英字を小文字にする。
根拠は `parseYesNoAssent / parses %j as %s` の `Yes`、`OK.`、`okです。` と
`parseChoiceSelection / resolves %j to %s` のラベル例、曖昧 ID の例である。
空白除去や複数句点への一般化を含め、正規化規則自体はテストで証明されない。
-/
def normalize (s : String) : Option String :=
  if s.toList.all supportedChar then
    let trimmed := s.trimAscii.toString
    let withoutStops := String.ofList <|
      (trimmed.toList.reverse.dropWhile (fun c => c == '.' || c == '。')).reverse
    some <| String.ofList <| withoutStops.trimAscii.toString.toList.map
      (fun c => if c.toNat < 128 then c.toLower else c)
  else none

/--
肯定の語彙と接頭辞の仮説。根拠は `parseYesNoAssent / parses %j as %s` の
6 肯定例。`了解` で始まる文字列への拡張などは有限例からの一般化である。
-/
def positive (s : String) : Bool :=
  s == "y" || s == "yes" || s == "ok" || s == "はい" ||
    s.startsWith "了解" || s.startsWith "okです"

/--
否定の語彙と接頭辞の仮説。根拠は同テストの 5 否定例。`no ` や
`許可しません` で始まる文字列への拡張は有限例からの一般化である。
-/
def negative (s : String) : Bool :=
  s == "n" || s == "no" || s == "nope" || s == "いいえ" ||
    s.startsWith "no " || s.startsWith "許可しません"

/--
正規化後、肯定または否定の語彙に該当すればその結果を返し、いずれにも
該当しない文字列を `unclear` とする仮説。根拠は同テストの肯定 6 例、
否定 5 例、不明 3 例。文字範囲外や両方の語彙に該当する場合は未モデル化。
未知の語をすべて `unclear` とすることはテストで証明されていない。
-/
def interpretAssent (answer : String) : PartialResult Assent :=
  match normalize answer with
  | none => .unmodeled
  | some text =>
    match positive text, negative text with
    | true, false => .known .yes
    | false, true => .known .no
    | false, false => .known .unclear
    | true, true => .unmodeled

/--
正規化済みの回答と ID またはラベルが一致する、0 始まりの位置を集める。
根拠は `parseChoiceSelection / resolves %j to %s` と曖昧ラベル・曖昧 ID の
各テスト。任意の文字列・選択肢への適用は仮説である。
-/
def matchingPositions (answer : String) (choices : List Choice) (byId : Bool) : List Nat :=
  (choices.zipIdx.filter (fun (choice, _) =>
    normalize (if byId then choice.id else choice.label) == some answer)).map Prod.snd

/--
数字だけの回答は 1 始まりの位置として扱う仮説。正の標準的な十進表記かつ
範囲内なら位置を返す。範囲外・0・先頭ゼロなどは未モデル化とし、数字でない
回答は番号として一致しない。根拠は `resolves %j to %s` の `2` → `B` という
1 例であり、番号一般の規則はその例からの一般化である。
-/
def numberPosition (answer : String) (count : Nat) : PartialResult (List Nat) :=
  match answer.toNat? with
  | none => .known []
  | some n =>
    if n > 0 && n <= count && toString n == answer then .known [n - 1]
    else .unmodeled

/--
ID・番号・ラベルの一致位置を結果へまとめる。単一方式の複数一致は選択なし、
異なる方式が同じ位置を指す場合はその位置を選ぶ。異なる位置への競合や、
曖昧な方式と別方式の併存は優先順位が未決のため未モデル化とする。
根拠は `resolves %j to %s` と曖昧 ID・ラベルのテスト。競合や一般の曖昧さの
扱いはテストからは決まらないため、前者は未モデル化、後者は仮説である。
-/
def resolveMatches (choices : List Choice) (ids numbers labels : List Nat) :
    PartialResult (Option String) :=
  let groups := [ids, numbers, labels]
  let active := groups.filter (fun positions => !positions.isEmpty)
  if active.any (fun positions => positions.length > 1) then
    if active.length == 1 then .known none else .unmodeled
  else
    match (ids ++ numbers ++ labels).eraseDups with
    | [] => .known none
    | [index] =>
      match choices[index]? with
      | some choice => .known (some choice.id)
      | none => .unmodeled
    | _ => .unmodeled

/--
生の回答と選択肢を正規化し、ID・1 始まり番号・ラベルの一致を解釈する。
根拠は `parseChoiceSelection / resolves %j to %s` と曖昧ラベル・曖昧 ID の
各テスト。個々の有限例を超える正規化・照合・不一致時の扱いは仮説である。
対応不能な文字、無効な番号、優先順位を決められない競合は未モデル化とする。
-/
def interpretChoice (answer : String) (choices : List Choice) : PartialResult (Option String) :=
  match normalize answer with
  | none => .unmodeled
  | some text =>
    if choices.all (fun c => (normalize c.id).isSome && (normalize c.label).isSome) then
      match numberPosition text choices.length with
      | .unmodeled => .unmodeled
      | .known numbers =>
        resolveMatches choices (matchingPositions text choices true) numbers
          (matchingPositions text choices false)
    else .unmodeled

end EscalationAnswerContract
