/-! # 回答解釈の下部：テスト由来の初版から現行挙動へ

対象は `packages/core/src/escalation/index.ts` が再 export する
`parseYesNoAssent` と `parseChoiceSelection`。生の回答文字列と選択肢から、
それぞれ yes/no/unclear、選択 ID または選択なしを得る境界である。
配送、環境変数、permission の最終決定、UI、永続化、同じ barrel の他の
export はモデル化しない。

このモデルはテスト由来の版 1b を出発点とする。版 1a は解釈を外部 `clues`
に渡していたため生入力と結果を比較できず、版 1b で同じ一本を改めた。
その後コードを読み、未モデル化だった選択方式の優先順位を広げた。
版 1b の既知の不一致をテストで失敗として示した後、オペレータの指示に従い、
今回の書き起こしでは現行の TS の振る舞いを記述する。これは理想の仕様としての
是認や A/B の裁定ではない（Issue #1311 `issuecomment-7863529653`）。

今回モデル化した正規化は ASCII、日本語の一部、全角 ASCII、丸数字 1–20、
半角カ行と対応する濁点・半濁点などを扱う。詳しい条件は `compatibilityChars` と
`composeKana` に記す。配列は通常の密な配列を Lean の `List` で表す。
それ以外の NFKC・結合文字・Unicode property、JS の孤立サロゲート、疎配列・
prototype・追加プロパティはまだモデル化・確認していない。`unmodeled` は Lean
側の未記述であり、TS の入力拒否、`unclear` や `undefined` を意味しない。
空に正規化された選択回答は選択肢の検査より先に `known none` となる。

[inq-3](https://github.com/otolab/agents-ensemble/issues/1311#issuecomment-7864590445)
に従い、製品の受入範囲の上限は今決めない。少なくとも何を受け付けるかを考える
材料として、下記の有限例を Lean と TS で別々に確認した。モデル化した範囲全体での
一致や一般の Unicode / JS 数値の全域一致、テスト自体の有効性は未確認である。
残す設計上の問いは `Bridges/EscalationAnswer.md` に記録する。

上部には permission stall の流れ（`Ensemble/Flow/Properties.lean`）があるが、
このモデルと回答解釈の対応・置き換えは確認していない。

## 性質とテスト・実装の対応を辿るための記録

テストは `packages/core/src/escalation/yes-no-assent.test.ts`、参照時点は
初版コミット `4861afbb`。名前は Vitest の describe / it 名で示す。
テストは `yes-no-assent.ts` を直接 import し、`index.ts` の再 export 経由
では呼ばない。このファイルに mock はない。戻り値のみを assert し、内部処理や
分岐への到達を観測しない。テスト自体の有効性も未検証である。
公開関数と Lean の対応は以下の**限定した静的対応**であり、テストによる
各分岐への到達・実装全域の一致は未検証である。

- **肯定・否定・不明**: 公開 `parseYesNoAssent` ↔ `interpretAssent`、
  `normalize`、`affirmativeWords`、`negativeWords`、`affirmativeForm` 等。
  `parseYesNoAssent / parses %j as %s` は
  肯定 6 件（`y`、`Yes`、`OK.`、`okです。`、`はい`、`了解しました`）、
  否定 5 件（`n`、`Nope`、`no thanks`、`いいえ`、`許可しません`）、不明 3 件
  （`maybe`、`I will think about it`、`どちらとも言えません`）について、
  それぞれ期待結果との `toBe` を行う。入力全般での分類や正規化は検査して
  いない。TS の `normalizeAnswer` と `parseYesNoAssent` の語彙集合・否定句の
  部分一致・接頭辞・接尾辞に対応する。正規化は限定範囲であり全域一致は未検証。
- **選択 ID の取得**: 公開 `parseChoiceSelection` ↔ `interpretChoice`、
  `matchingPositions`、`numberPosition`、`resolveMatches`。`parseChoiceSelection /
  resolves %j to %s` は、固定の A/Ship now・B/Wait for review・C/Cancel の
  3 選択肢について、`B`、`2`、`wait for review`、`Wait for review.` の各回答で
  `B` を `toBe` で確認する。結果が同じ B なので、実際に通った内部方式や
  異なる選択肢への一般性はそれだけでは分からない。TS は
  `parseChoiceSelection` の ID、ラベル、数字の順で照合する。Lean の
  `resolveMatches` はその優先順位をモデル化するが、正規化は部分的である。
- **不一致**: 公開 `parseChoiceSelection` ↔ `interpretChoice`、`resolveMatches`。
  上記 `resolves %j to %s` は、同じ 3 選択肢と `unknown` に対して `undefined`
  を `toBe` で確認する。この 1 例だけでは任意の不一致に対する性質も、内部で
  不一致として判定されたかも分からない。TS の `parseChoiceSelection` は
  全方式が不一致なら `undefined` を返す。正規化が未対応のとき Lean は
  選択なしではなく `unmodeled` とする。
- **曖昧なラベル**: 公開 `parseChoiceSelection` ↔ `matchingPositions` と
  `resolveMatches`。`parseChoiceSelection / does not guess when multiple options
  share a label` は、A と B のラベルがともに `Keep` の選択肢に回答 `Keep` を
  与え、戻り値が `undefined` であることだけを確認する。他の回答・組合せや
  優先順位は検査していない。TS の `parseChoiceSelection` は ID の照合後に
  ラベルを照合し、複数一致なら `undefined`。Lean の `resolveMatches` は
  これに対応するが、ラベルを比較する正規化は部分的である。
- **曖昧な ID**: 公開 `parseChoiceSelection` ↔ `normalize`、`matchingPositions`、
  `resolveMatches`。`parseChoiceSelection / does not guess when normalized option
  ids are ambiguous` は、ID が `A` と `a.` の 2 選択肢に回答 `A` を与え、
  `undefined` を確認する。正規化自体は観測しておらず、別の処理による同じ
  結果も排除していない。TS の `parseChoiceSelection` は ID の複数一致で
  `undefined` を返す。`normalizeAnswer` と Lean の `normalize` の全域一致は未検証。

コード読解で追加した比較例は `packages/core/src/escalation/` の
`yes-no-assent-contract-alignment.test.ts`（describe `choice priority and number`）
と `ContractChecks.lean` に並ぶ。TS テストは `index.ts` の公開 export を呼ぶ。
新規例は振る舞いの有限確認であり、既存テストの有効性を検証するものではない。

- `prefers an id over a conflicting one-based position` は回答 `2` で ID `2` と
  2 番目の ID `B` が競合する例を `2` と assert し、`B` でないことも確かめる。
  TS の ID 一致による早期 return ↔ `matchingPositions` / `resolveMatches`。
- `prefers a label over a conflicting one-based position` はラベル `2` の先頭
  選択肢と 2 番目の選択肢が競合する例を `A` と assert。TS のラベル一致による
  早期 return ↔ 同じ Lean 定義。
- `does not fall back from ambiguous ids to a unique label` と `does not fall
  back from ambiguous labels to a position` は、それぞれ複数 ID・複数ラベルが
  別方式と競合しても `undefined` と assert。TS の各段の複数一致による早期
  return ↔ `matchingPositions` / `resolveMatches`。
- `does not select an invalid number %s` は選択肢に該当する ID とラベルがない
  `0`、`01`、`4` を `undefined` と assert。TS の番号正規表現と配列参照 ↔
  `numberPosition` / `resolveMatches`。各分岐に実際に到達したかの計測はない。

`yes-no-assent-test-first-differences.test.ts / observed behavior for test-first
 differences` は、版1bの期待から現行挙動へ更新した12例と、旧版で未モデル化の
 `ＹＥＳ`・`ｶﾞ`・`①` の3例を assert する。混在回答の否定は TS の否定句
 部分一致 ↔ `containsAny` / `interpretAssent`、空回答は TS の空文字拒否 ↔
 `interpretChoice`、記号・空白と日本語の正規化は TS `normalizeAnswer` ↔
 `compatibilityChars` / `composeKana` / `normalize` に対応する。実行時に各分岐を
 通ったかは計測していない。現行結果は理想の仕様の承認ではない。

`ContractChecks.lean` は生入力によるモデル内の有限例で、対応する例は TS 側にも
ある。両方の実行は有限例の比較であり、全域の一致やテスト自体の有効性を
証明しない。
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

/--
部分的な NFKC の文字変換。ASCII 印字文字・ASCII 空白、句点、日本語の
U+3040–30FF・U+4E00–9FFF のうち単独で NFKC 変換を要しない文字、全角 ASCII、
丸数字 1–20、半角カ行と半角濁点を扱う。日本語の互換文字 `゛゜ゟヿ` や
その他の文字は未対応。組み合わせの正規化は `composeKana` が扱う。
根拠は TS `normalizeAnswer` と今回の現行挙動テストで、全 Unicode の実装ではない。
-/
def compatibilityChars (c : Char) : Option (List Char) :=
  let n := c.toNat
  if n >= 0xff01 && n <= 0xff5e then some [Char.ofNat (n - 0xfee0)]
  else if n >= 0x2460 && n <= 0x2473 then some (toString (n - 0x245f)).toList
  else if n >= 0xff76 && n <= 0xff7a then some [Char.ofNat (0x30ab + 2 * (n - 0xff76))]
  else if n == 0xff9e then some ['゙']
  else if n == 0xff9f then some ['゚']
  else if (n >= 32 && n <= 126) || (n >= 9 && n <= 13) || c == '。' ||
      ((n >= 0x3040 && n <= 0x30ff) && !(['゛', '゜', 'ゟ', 'ヿ'].contains c)) ||
      (n >= 0x4e00 && n <= 0x9fff) then some [c]
  else none

/-- 全文字が対応済みの場合だけ、部分的な互換文字変換を連結する。 -/
def compatibilityString : List Char → Option (List Char)
  | [] => some []
  | c :: rest => do
      let head ← compatibilityChars c
      let tail ← compatibilityString rest
      pure (head ++ tail)

/--
対応するかなと結合濁点・半濁点を合成する。未対応の組合せは推測しない。
TS の NFKC と、`か` + U+3099 / `ｶﾞ` の今回の現行挙動テストに対応する。
-/
def kanaPair (base mark : Char) : Option Char :=
  let (bases, composed) :=
    if mark == '゙' then
      ("かきくけこさしすせそたちつてとはひふへほうカキクケコサシスセソタチツテトハヒフヘホウ",
       "がぎぐげござじずぜぞだぢづでどばびぶべぼゔガギグゲゴザジズゼゾダヂヅデドバビブベボヴ")
    else if mark == '゚' then ("はひふへほハヒフヘホ", "ぱぴぷぺぽパピプペポ")
    else ("", "")
  match bases.toList.findIdx? (fun c => c == base) with
  | none => none
  | some index => composed.toList[index]?

/-- 結合濁点・半濁点を直前のかなと合成し、対応できない場合は未モデル化とする。 -/
def composeKana : List Char → Option (List Char)
  | [] => some []
  | [c] => if c == '゙' || c == '゚' then none else some [c]
  | c :: next :: rest =>
    if c == '゙' || c == '゚' then none
    else if next == '゙' || next == '゚' then do
      let combined ← kanaPair c next
      let tail ← composeKana rest
      pure (combined :: tail)
    else do
      let tail ← composeKana (next :: rest)
      pure (c :: tail)

/--
対応範囲の文字列を部分的に NFKC 変換し、ASCII 英字を小文字にする。
TS が削除する ASCII 空白・記号と `。`・`゠`・`・` は位置を問わず除去する。
TS `normalizeAnswer` と現行挙動の有限テストが根拠であり、全 Unicode への
同値は主張しない。対応不能な文字や結合は `none` にする。
-/
def normalize (s : String) : Option String := do
  let chars ← compatibilityString s.toList
  let composed ← composeKana chars
  let kept := composed.filter (fun c =>
    if c.toNat < 128 then c.isAlphanum else c != '。' && c != '゠' && c != '・')
  pure <| String.ofList <| kept.map (fun c => if c.toNat < 128 then c.toLower else c)

/-- 肯定語彙。テストの肯定例に加え、TS の `AFFIRMATIVE_ANSWERS` を根拠とする。 -/
def affirmativeWords : List String :=
  ["y", "yes", "yeah", "yep", "yup", "sure", "certainly", "absolutely", "correct", "true", "1",
   "ok", "okay", "yesplease", "okplease", "okayplease", "はい", "ええ", "うん", "そう", "そうです",
   "いいです", "いいですよ", "いいよ", "大丈夫", "大丈夫です", "問題ない", "問題ありません", "了解",
   "了解です", "了解しました", "承知", "承知しました", "お願いします", "許可", "許可します", "許可して",
   "進めて", "進めてください", "賛成", "賛成です", "可", "可能", "承認", "承認します", "オーケー"]

/-- 否定語彙。テストの否定例に加え、TS の `NEGATIVE_ANSWERS` を根拠とする。 -/
def negativeWords : List String :=
  ["n", "no", "nope", "nah", "negative", "false", "0", "cancel", "deny", "dont", "notokay", "notok",
   "nothanks", "いいえ", "いや", "いやです", "だめ", "駄目", "ダメ", "だめです", "許可しない",
   "許可できない", "許可しません", "拒否", "拒否します", "不可", "やめて", "やめます", "中止", "中止します"]

/-- 指定した語のいずれかが文字列のどこかにあるか。TS の否定語句の部分一致に対応。 -/
def containsAny (s : String) (words : List String) : Bool :=
  words.any (fun word => (s.splitOn word).length > 1)

/-- 指定した接頭辞のいずれかに当たるか。TS の日本語否定接頭辞に対応。 -/
def startsAny (s : String) (words : List String) : Bool :=
  words.any (fun word => s.startsWith word)

/-- 肯定の語と接尾辞の組。TS の日本語・英語の肯定表現に対応する。 -/
def affirmativeForm (s : String) : Bool :=
  let japanese := ["はい", "ええ", "うん"]
  let english := ["yes", "yeah", "yep", "yup", "sure", "certainly", "absolutely", "correct", "true", "ok", "okay"]
  let jaSuffix := ["", "です", "お願いします", "でお願いします", "進めてください", "許可します"]
  let enSuffix := ["please", "thanks", "です", "ですよ", "だよ", "お願いします"]
  japanese.any (fun stem => jaSuffix.any (fun suffix => s == stem ++ suffix)) ||
    english.any (fun stem => enSuffix.any (fun suffix => s == stem ++ suffix))

/--
現行の assent を表す。強い否定語句、肯定語彙、否定接頭辞、肯定の語形の順に
判断し、いずれも該当しなければ `unclear`。TS `parseYesNoAssent` の静的読解と
既存テスト・今回の現行挙動テストが根拠である。これは運用上の理想の是認ではない。
正規化できない入力は未モデル化である。
-/
def interpretAssent (answer : String) : PartialResult Assent :=
  match normalize answer with
  | none => .unmodeled
  | some text =>
    if negativeWords.contains text || containsAny text ["許可しません", "許可できません", "拒否します", "やめます", "中止します"] then .known .no
    else if affirmativeWords.contains text then .known .yes
    else if startsAny text ["いいえ", "いや", "だめ", "駄目", "ダメ", "許可しない", "許可しません", "許可できない", "拒否", "不可", "やめて", "中止"] then .known .no
    else if affirmativeForm text then .known .yes
    else .known .unclear

/--
正規化済みの回答と ID またはラベルが一致する、0 始まりの位置を集める。
根拠は `parseChoiceSelection / resolves %j to %s` と曖昧ラベル・曖昧 ID の
各テスト、および TS の `parseChoiceSelection` の `filter`。正規化に差がある
ため、任意の文字列・選択肢に対する一致は未検証である。
-/
def matchingPositions (answer : String) (choices : List Choice) (byId : Bool) : List Nat :=
  (choices.zipIdx.filter (fun (choice, _) =>
    normalize (if byId then choice.id else choice.label) == some answer)).map Prod.snd

/--
数字だけの回答は 1 始まりの位置として扱う。正の標準的な十進表記かつ
範囲内なら位置を返し、0・先頭ゼロ・範囲外・数字でない回答は番号として
一致しない。根拠は `resolves %j to %s` の `2` → `B` と、TS の
`parseChoiceSelection` の正規表現・配列参照。番号以外の優先方式による
一致は、結果を選ぶ際に番号より優先する。正規化や JS 数値表現の全域対応は未検証。
-/
def numberPosition (answer : String) (count : Nat) : List Nat :=
  match answer.toNat? with
  | none => []
  | some n =>
    if n > 0 && n <= count && toString n == answer then [n - 1] else []

/--
ID、ラベル、番号の順に、最初に一致した方式の位置を選ぶ。最初の方式で
複数一致したら、それ以下の方式を見ず選択なしとする。根拠は曖昧 ID・ラベルの
テストと TS `parseChoiceSelection` の早期 return。方式が競合する場合の優先順位は
既存テストが述べないためコード読解を根拠とする。入力の正規化が違う場合は
TS と比較できない。各方式に存在しない位置を与えた場合は未モデル化。
-/
def resolveMatches (choices : List Choice) (ids numbers labels : List Nat) :
    PartialResult (Option String) :=
  let matched := if !ids.isEmpty then ids else if !labels.isEmpty then labels else numbers
  match matched with
  | [] => .known none
  | [index] =>
    match choices[index]? with
    | some choice => .known (some choice.id)
    | none => .unmodeled
  | _ => .known none

/--
生の回答と選択肢を正規化し、ID・1 始まり番号・ラベルの一致を解釈する。
根拠は `parseChoiceSelection / resolves %j to %s` と曖昧ラベル・曖昧 ID の
各テストと TS の `parseChoiceSelection`。優先順位と番号の規則はコード読解を
根拠とし、既存テストだけからは言えない。対応不能な文字は未モデル化とする。
空入力の現行挙動を表すが、それが設計上望ましいという裁定ではない。
-/
def interpretChoice (answer : String) (choices : List Choice) : PartialResult (Option String) :=
  match normalize answer with
  | none => .unmodeled
  | some text =>
    if text == "" then .known none
    else if choices.all (fun c => (normalize c.id).isSome && (normalize c.label).isSome) then
      resolveMatches choices (matchingPositions text choices true)
        (numberPosition text choices.length) (matchingPositions text choices false)
    else .unmodeled

end EscalationAnswerContract
