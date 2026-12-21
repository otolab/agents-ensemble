# 回答解釈：印つきの仮置きによる最初の照合（#1327）

[対応表](../BRIDGE.md) · [下部](../Packages/core/src/escalation/Contract.lean) · [局所検査](../Packages/core/src/escalation/ContractChecks.lean) · [Issue #1327](https://github.com/otolab/agents-ensemble/issues/1327) · [前2回の Issue #1311](https://github.com/otolab/agents-ensemble/issues/1311)

## #1327 の最初の小循環

前提の #1326 は `e29f61b2` でマージされ、clean な Issue ブランチを同コミットへ
fast-forward した。改訂済み `describe-lower.md` と Issue #1327 の合意に従う。
本文に残る旧記述との差は認識したうえで、今回は明示された試行指示で進めた。
試行当初は本文・Skill を改訂していない。その後のオペレータ指示による Skill への
局所的な追記は、下記の改善候補の項に履歴を記す。本文は変更していない。

### 印と呼び出しのつながり

- **[設計]** #1324 の `choiceBoundary`、`uniquelyResolves`、`ambiguousLabel`、
  `ambiguousIds`、`choiceMeaning`、`assentMeaning` を維持した。根拠は
  `docs/operator-input.md:68–69`、二関数の docstring、元の曖昧 label / normalized ID
  の description。既存定義の本体は変更せず、出典の印を付けた。
- **[仮置き]** `trialNormalize` は前後の ASCII 空白のみ除去。
  `trialMatches` と `trialNumber` → `trialPositions` → `trialChoice` の順に、
  ID・label・番号の三方式を位置で合併し、唯一の位置なら元の ID を返す。
  `trialResolves` はこの位置集合の所属を意味関係として表す。
  三方式と1始まりは設計に由来するが、文字列の同一視・番号の字句規則・競合時の
  非選択は仮置きである。計算全体に設計の印は付けない。
- **[仮置き]** `trialAssent` は `はい` / `yes`、`いいえ` / `no` の完全一致だけを
  分類し、他を暫定的に `unclear` とする。`trialUnrecognized` は同じ語彙の外という
  前提を `assentMeaning` に渡せる形にしたもの。これらの語彙と判定法は設計ではない。
- **[観測]** 以下の TS 結果は公開 barrel から今回実行したもの。旧テストの期待値や
  旧12件は正解表にせず、`は・い` 等の論点を選ぶ材料にした。旧12件を全面再実行して
  おらず、履歴の差も消していない。

今回の意味比較は、仮置きが計算した選択結果・assent分類と TS の結果の直接比較である。
`choiceMeaning` / `assentMeaning` に具体関係を渡した充足検査は、8例についても
行っていない。したがって設計側の約束の充足を照合したものではない。上部・中間は未接続。

### 仮置きごとの由来

設計文が形を決める範囲と、資料を読んだうえで比較のために選んだ部分を分けて記す。
計画前に `packages/core/src/escalation/yes-no-assent.ts` の `normalizeAnswer`、
`parseChoiceSelection`、`parseYesNoAssent` と語彙集合、同 `yes-no-assent.test.ts` の
二関数の例と曖昧さの description を実際に読んでいる。旧モデル `4efffc1b` の
`normalize`、`matchingPositions`、`numberPosition`、`resolveMatches`、`interpretAssent`
等と旧観測も読んだため、実装から独立に導出したものではない。

| 仮置き | 設計から決まる部分／実際の読み取りと選択 |
|---|---|
| `trialNormalize` | `docs/operator-input.md:68–69` は空白等の同一視を定めない。実装 `normalizeAnswer` と旧 `normalize` の広い処理を読んだが写さず、改訂手順の例と合意した計画に沿って前後空白だけに縮め、LeanではASCII空白とした。 |
| `trialMatches` | 同文書の ID / label での解決は一致規則まで決めない。実装 `parseChoiceSelection` の正規化後の等値比較、元テストの曖昧さの例、旧 `matchingPositions` を読み、一致判定を `trialNormalize` 後の完全一致として具体化した。 |
| `trialNumber` | 同文書が1始まり番号を定めるが字句規則は決めない。実装 `parseChoiceSelection` の正の十進表記の正規表現と旧 `numberPosition` を読み、正規の十進表記だけを `index + 1` の文字列との等値で表す仮置きにした。 |
| `trialPositions` | 同文書が三方式を挙げるが合成順序は決めない。実装 `parseChoiceSelection` と旧 `resolveMatches` の ID→label→番号という優先順位・旧競合例を読んだうえで、それを採らず、計画時に最小の代案として位置の合併を選んだ。 |
| `trialResolves` | #1324 の `uniquelyResolves` / `choiceMeaning` が取る関係の型に合わせ、`trialPositions` の所属を関係にする記述上の選択。解決規則の由来は同じ合併方式であり、別の設計文から導いたものではない。 |
| `trialChoice` | 同文書の一意解決時の選択／それ以外の非選択を形の材料とした。一意性の判定は実装の優先順位ではなく計画上の `trialPositions` の単一性で具体化したので、設計の充足が確認された評価器ではない。 |
| `trialAssent` | 同文書と関数docstringが三分類・判定不能時の `unclear` を述べるが語彙は定めない。実装の `AFFIRMATIVE_ANSWERS` / `NEGATIVE_ANSWERS` と元テスト、旧 `interpretAssent` を読んだうえで計画で4語に絞った。各語をどの資料から個別に採ったかは当時記録しておらず、それ以上の由来は確定できない。 |
| `trialUnrecognized` | `assentMeaning` の前提の型を材料に、`trialAssent` で選んだ4語の外を暫定的な前提とする記述上の選択。語彙の由来と限界も `trialAssent` を引き継ぎ、設計文が語彙外すべてを判定不能と決めたものではない。 |

これらの由来は印を設計へ変更する根拠ではない。実装やテストを読んだことと、
その処理をそのまま写したことも区別する。

### 生入力8例の独立実行結果

通常候補は `[(A, Keep), (B, Wait)]`。空白は入力の一部である。

| 入力と候補 | Lean の仮置き | 今回の TS 観測 | 内訳 |
|---|---|---|---|
| choice ` B `、通常候補 | `some B` | `B` | 一致 |
| choice `Keep`、通常候補 | `some A` | `A` | 一致 |
| choice `2`、通常候補 | `some B` | `B` | 一致 |
| choice `Keep`、`[(A, Keep), (B, Keep)]` | `none` | `undefined` | 一致 |
| choice `2`、`[(2, 2), (B, 2)]` | `none` | `2` | 不一致 |
| assent ` はい ` | `yes` | `yes` | 一致 |
| assent `no` | `no` | `no` | 一致 |
| assent `は・い` | `unclear` | `yes` | 不一致 |

候補内 ID の所属だけでなく、どの候補を選ぶか・非選択か、assent の三分類を区別した。
Lean の `none` と TS の `undefined`（JSON 出力では `null`）だけを同じ非選択と表記した。
これらは未モデル化を表さない。内部のどの分岐を通ったかや、運用上の正しさは
比較していない。8例の範囲外の一致・不一致、受入上限は示さない。

### 食い違いから返す問い（未裁定）

1. **方式競合と曖昧 label。** 回答 `2`、候補 `[(2, 2), (B, 2)]` では、
   `trialMatches` は ID の位置0だけに一致し、label は位置0・1に一致、
   番号は位置1に一致する。仮置きの `trialResolves` は位置0・1に成立するので
   `uniquelyResolves` は成立せず、非選択になる。TS は ID `2` を返した。
   さらに、`labelMatches` に `trialMatches` が真という関係を仮に与えると、
   `ambiguousLabel` は i=0、j=1、first=(2,2)、second=(B,2) を witness に成立すると
   式から読める。その読みでは非選択が要求され、TS 観測と食い違うが、具体関係を
   渡した充足検査を行った結果ではない。
   ID が一意なら重複 label を無視してよいのか、それとも推測しない約束を優先するのか。
   `resolves` を「ID優先で解決」と読む場合は位置0が一意となり、同じ入力で
   `choiceMeaning` の一意解決方向は `some 2`、曖昧 label 方向は `none` を要求して
   競合する。これは別の解釈の帰結であり、今回の仮置きの一意解決とは混同しない。
   既存の条件式はどちらも変更していない。
2. **内部記号を無視する範囲。** `は・い` は少数語・前後空白のみの仮置きでは
   `unclear`、TS では `yes`。明示語の途中の記号まで消して肯定と読むべきか。
   この差は粗い正規化・語彙の選び方からも生じる。設計に不足があると断定せず、
   現段階ではどちらが設計か、A/B かは裁定しない。

二つの問いは設計上の未決事項の候補である一方、仮置きの粗さに由来し得る。
仮置きによる非選択・`unclear` は製品の受入上限ではなく、比較を始めるための
暫定値である。少なくともこれらの入力を比較した、という範囲の記録にとどめる。

### 再現と検証

```sh
cd formal/lean && lake build --wfail
# 同じ8入力の Lean 出力だけを再表示する場合:
lake env lean Packages/core/src/escalation/ContractChecks.lean
# リポジトリルートから:
pnpm --filter @agents-ensemble/core exec vitest run src/escalation/answer-interpretation-trial.test.ts --configLoader runner
```

Lean は `#guard` と `#eval`、TS は入力と結果の JSON 出力を用い、別々に実行して
上表で突き合わせた。自動差分基盤ではない。追加TSテスト3件の成功は、観測出力・
型域・比較器の局所検査の成功であり、仮置きと製品の一致を合格条件にしていない。
既存の製品テスト・期待値は不変。感度確認は実際の通常候補の結果を別の候補内 ID
`A` に、`yes` を `no` に差し替えると区別できることを両側で確認する。

依存は `pnpm install --frozen-lockfile --ignore-scripts` で準備した。
初回の Lean コマンドは誤って root で実行し toolchain 未設定で失敗したが、
規約どおり `formal/lean/` から実行し直し、338 jobs の build が成功した。
Lean LSP の両ファイルの診断は完了し、エラー・警告なし（検査側の `#eval` の情報のみ）。
最終 Vitest は追加3件と元の `yes-no-assent.test.ts` 21件の計24件が成功。
旧12差分の全面再実行はしていない。`git diff --check` も成功した。
一般定理は追加しておらず、全域同値や条件付き約束の一般充足は検証していない。

### 3回を並べた最終評価

| 観点 | #1315：テスト先行から計算を広げた試行 | #1324：約束中心に見直した試行 | #1327：今回の印つき仮置き |
|---|---|---|---|
| 初めの比較範囲の見通し | 初版は解釈を外部 clues に委ね、生入力では比較できなかった。版1bで語彙・正規化を具体化して生入力の有限比較が成立した | 約束と未記述の前提は見通せたが、生入力の意味関係は未確立。照合は候補内ID等の直接制約にとどまった | 最小の正規化・三方式の合併・少数語を先に仮置きし、予定した8例で選択ID・非選択・assentを比較できた。8例以外の見通しは未検証 |
| 設計・仮置き・観測の区別 | テストやコードから組み立てた規則と設計との区別が曖昧になった。現行観測は得たが、それは設計の確定ではなかった | 出典つき約束、未記述の意味関係、旧観測を明確に分離した。一方、具体化の仮置きは置かず、比較する中身が不足した | 既存約束は設計、新規の計算全体は仮置き、TS出力は観測と明記。設計の定義から仮置きへの依存は追加していない。印と説明の十分性は独立レビュー未実施 |
| 穴や差を出せた時点 | 生入力で比較できる版1bを作った後、コード読解で語彙・正規化・競合の差を発見した。初版の外部化を見直す工程が必要だった | 書き起こしで意味関係・方式間競合等の穴は示せたが、新しい記述で意味の食い違いを実行して出す段階には届かなかった | 最初の計算と8入力の独立実行で、競合と内部記号の2件の差を出した。広い正規化や一般runner、旧12件の全面再実行は必要なかった |

**評価の限界：** 差が出たことから言えるのは、最小の仮置きで比較を始められたところまでであり、
結果は仮置きの選び方に左右される。方法の有効性の評価には、別対象・別の書き手での再現が必要である。

前2回の経緯の根拠は [#1311 の初版報告](https://github.com/otolab/agents-ensemble/issues/1311#issuecomment-7863209933)、
[版1b報告](https://github.com/otolab/agents-ensemble/issues/1311#issuecomment-7863259143)、
[初回の差](https://github.com/otolab/agents-ensemble/issues/1311#issuecomment-7863269492)、
[#1324 の試行報告](https://github.com/otolab/agents-ensemble/issues/1311#issuecomment-7899051515)。
今回は過去の資料と差を知った状態で同じ対象を扱っており、独立した初見の比較実験ではない。

最初の比較までに要したのは、前提と履歴・出典の確認、既存定義への印の追加、
仮置きの計算8定義、8入力の guard / 出力、TS観測用テスト、依存の準備だった。
初回実行で差が出た後はモデルを拡張せず、説明とセルフチェックを整えて終えた。
8例は有限の試行・報告として区切った範囲であって、製品受入範囲を狭める判断ではない。

書きにくかったのは、設計に由来する三方式と、方式をどう合成するかの仮置きが
同じ計算に現れる点だった。`describe-lower.md` の改善候補は次の三つ。

- 仮置きの由来が設計の文か、実装・テストの読み取りかを書く。当初は改善候補のみとしたが、
  そのうち実装から書き起こした仮置きのファイル・関数などを記録する指示は、
  [オペレータの追加指示](https://github.com/otolab/agents-ensemble/issues/1327#issuecomment-7902880911)で
  [`describe-lower.md` の「2. 置く」](../../../.agents/skills/contract-layers/describe-lower.md#2-置く)に追記した。
- 混在した計算全体には仮置きの印を付け、呼び出す定義と、具体化した約束の出典も辿れるようにする。
- 返す差を「仮置きと観測の差」「既存の条件付き約束と観測の差」に分け、条件が競合するなら同じ入力で各前提を列挙する。

今回の記述ではこれらを試した。上記の局所的な手順追記を除き、他の改善候補の採用や
方法論全体の正式採用、別対象でも同じ効果があるという一般化は行わない。
一致率の向上ではなく、由来を区別した最小の仮置きで比較を始め、
問いの候補を出せたことが成果である。設計側の約束の充足を確認したという結論ではない。

### 受け入れ条件と検査資産のセルフチェック

- `Contract.lean` の全18宣言（型2、既存定義8、仮置き8）に印と出典／目的を付けた。
  設計の定義の本体は #1324 から不変であり、仮置きへの呼び出しを追加していない。
  観測は別表と実行出力に置き、観測から設計を確定する定義は置いていない。
- 生文字列8例を別々に実行して具体結果を比較し、2件の差を上の具体的な問いとして
  Issueにも返した。一般充足・全域同値・A/B裁定・上部の置き換えは主張しない。
- #1324 の直接制約の guard 6件、旧36 guard の移行記録、既存TS観測テストは
  削除・置換していない。移行記録の「新しい記述」は #1324 時点を指す旨だけ補った。
  今回の追加は既存の観測保持や退行検出を置き換えるものではない。
- 新規TSの最初の2テストは観測出力と型域の確認、3番目は比較の感度の局所検査。
  意味比較そのものは独立実行の表の突き合わせであり、出力テストの成功だけで
  意味の一致や製品の正しさを判定していない。Lean guard は仮置き内の退行を検出する。
- 追加指示前の成果物は下部・検査・試行用TS・この記録の4ファイルで、方法論も凍結していた。
  その後、上記の指示で `describe-lower.md` の局所的な追記だけを追加した。
  製品・既存TSテスト・上部・中間は引き続き不変であり、設計の確定ではない。

## #1324 時点の下部と照合の範囲（履歴）

対象は `packages/core/src/escalation/index.ts` が再 export する二関数。Lean は
回答・選択肢と戻り値に課す関係を記述し、回答から戻り値を計算する評価器ではない。
製品コードと元 TS テストは変更していない。

| TS のファイル | 関数 | Lean の定義 | 根拠と未記述 |
|---|---|---|---|
| `packages/core/src/escalation/yes-no-assent.ts` | `parseChoiceSelection` | `selectedIdInChoices`、`noSelectionForEmptyChoices`、`choiceBoundary` | `docs/operator-input.md` の候補への一意解決に基づく直接制約。ID 所属は位置の一意性ではなく、空候補は意味解釈の検証ではない |
| 同上 | `parseChoiceSelection` | `uniquelyResolves`、`ambiguousLabel`、`ambiguousIds`、`choiceMeaning` | 同文書の選択・非選択と元テストの曖昧 label / normalized ID の description。具体入力と未記述の解決・一致関係の対応、方式間競合は未確立 |
| 同上 | `parseYesNoAssent` | `Assent`、`assentMeaning` | 同文書と docstring の判定不能を否定にしない約束。何が判定不能か、具体的な語彙・語形は未記述 |

`choiceMeaning` は一意解決なら選択、一意解決がなければ非選択、曖昧 label / ID
なら非選択を条件付きで述べる。解決・一致・判定不能は結果から推測せず、前提の
整合性も仮定しない。条件が重なって結論が競合する場合は未裁定である。
条件付きの式が書けることと具体入力で前提を確認できることは別である。

### 直接制約の有限照合

`packages/core/src/escalation/choice-boundary-relation.test.ts` は、公開 export の
`parseChoiceSelection` について、密な配列を使う **12 入力**（空候補3件を含む）で
実際の結果が候補 ID 内または非選択か、空候補なら非選択かをそれぞれ検査し、
12件とも成功した。結果の具体値を契約の期待表としては使わない。別の **1 テスト**は
仮の候補外 ID と空候補での選択を局所 TS 関係が拒否すること等を確かめる。
これらの仮の結果は製品の観測ではない。

`ContractChecks.lean` の `#guard` はモデル内で、仮の候補外 ID と空候補での選択を
各関係および合成関係が拒否することを確かめる。TS 側の二関係との対応はコードの
**静的な並記とレビュー**であり、Lean を呼ぶ自動差分ではない。選択 ID が候補内という
制約から、空候補なら非選択は定義上従うので、二つを独立の保証として数えない
（この含意の一般定理は証明していない）。候補内 ID であれば誤った候補でもこの制約を
通りうる。重複 label、語彙、方式間競合や yes/no の意味を照合したことにはならない。

具体入力で `resolves` 等の前提が成り立つかは今回確立していないため、Keep、A/a、
番号等の元テスト例を新しい意味上の約束との一致として数えない。元作者の具体例や
旧 TS 観測はそのまま有意な記録として残る。これは一般に意図の照合が不可能という
結論ではなく、今回の根拠と表現で確認できた範囲の限界である。

旧 `7bfca8e42efb6dffa9ed5abde44d93755eda3d2f` の **36 guard** は
[局所検査の移行表](../Packages/core/src/escalation/ContractChecks.lean) に個別記録。
21件は TS 観測、11件は TS 観測かつ新しい所属制約に対応しうる部分、4件は新記述で
旧 Lean の問いを評価できない例。11件も具体的選択の正当性の照合ではない。
旧計算モデルは履歴に残し、第二の下部としては残していない。

## 旧モデルの有限観測と設計上の問い

以下は旧下部 `7bfca8e42efb6dffa9ed5abde44d93755eda3d2f` に対する記録であり、
Lean の定義名・モデル化範囲・有限照合を現行下部の説明として読まない。
旧観測、人の判断、未裁定の設計上の問いは履歴として保持する。

`packages/core/src/escalation/index.ts` の `parseYesNoAssent` と
`parseChoiceSelection` を対象とする。旧下部は、テスト先行版を出発点とし、
オペレータの指示により**現行 TS の振る舞いを記述する**。これは振る舞いを
理想として是認することでも、A/B の裁定でもない
（[進め方の記録](https://github.com/otolab/agents-ensemble/issues/1311#issuecomment-7863529653)）。
上部外形への対応・置き換えは未接続であり、ここに中間の結論や証明はない。

### 検討すべき事柄（旧モデルの観測）

| 論点 | 今回の現行観測と下部 | 設計上の問い（未裁定） |
|---|---|---|
| 肯定と拒否の混在 | `了解ですが拒否します` は TS で `no`。`parseYesNoAssent` の否定句部分一致に対応し、Lean `interpretAssent` / `containsAny` も有限例で `no` | 混在回答を否定と決める扱いが、オペレータの意図と permission の運用に適切か |
| 未知の回答 | `了解待ち`、`no more` は TS で `unclear`。`okay` は `yes`。Lean `interpretAssent` がそれぞれの有限例に対応 | 語彙や接頭辞・接尾辞の範囲、肯定も否定もできない回答の扱いは適切か |
| 空回答 | 空回答・空 ID の組で TS は `undefined`。`parseChoiceSelection` の空文字拒否に対応し、Lean `interpretChoice` も選択なし | 空 ID を持つ選択肢や、空回答を拒むことは利用者向け契約として妥当か |
| 正規化 | `A-B` / `A B` は `AB`、`は。い` / `は・い` は `はい` として扱われる。`-2` は `2` として2番目を選びうる。TS の `normalizeAnswer` と Lean `normalize` に部分的な対応 | 文字列中の記号・空白を無条件に消すこと、番号と ID・ラベルの競合時の優先順位は望ましいか |
| Unicode | `か` + U+3099 と `が`、`ｶﾞ` と `ガ`、`①` と `1`、全角 `ＹＥＳ` は、今回の有限例では TS と下部の結果が対応 | どの入力範囲を運用上保証すべきか。NFKC・文字種別を削ることが曖昧な入力や ID に与える影響は妥当か |

根拠テストは `packages/core/src/escalation/yes-no-assent-test-first-differences.test.ts`
の `observed behavior for test-first differences` と、
`yes-no-assent-contract-alignment.test.ts` の `choice priority and number` /
`observed behavior requiring design review`。旧版の `ContractChecks.lean` に対応する
有限例を並べた。現行の同ファイルはその個別移行記録である。版1bの期待を付けた12例が TS 上で意図的に失敗した段階は
`58db1af5`、現行挙動に期待を更新した段階は `c0ffb7fc`。
[入力・旧期待・実際の結果](https://github.com/otolab/agents-ensemble/issues/1311#issuecomment-7863544954)
を参照。テストは戻り値を確認するもので、分岐到達やテストの有効性全般、
実装とモデルの全域一致を示さない。

### 旧モデルの範囲と未接続

[inq-3 の方針](https://github.com/otolab/agents-ensemble/issues/1311#issuecomment-7864590445)
は、今は受入範囲を厳密に閉じず「少なくともこれは受け付ける」とするもの。以下は
その検討材料として、今回モデルに書いたことと実際の照合を分けて示す。モデルの範囲を
そのまま製品の受入保証に読み替えず、製品が受け付ける範囲の上限も決めない。

- **今回モデルに書いたこと**: 通常の密な配列を Lean の `List` で表し、ASCII、
  限定した日本語、全角 ASCII、丸数字 1–20、半角カ行・対応する濁点などの部分的な
  正規化を扱う。詳細は `Contract.lean` の `compatibilityChars` / `composeKana`。
  モデル化した範囲全体を TS と照合したわけではなく、その全体の一致は保証しない。
- **実際に照合した入力**: `ContractChecks.lean` と TS テストに並ぶ既存テスト由来の
  9例、選択方式・番号の7例、今回の現行観測15例。それぞれ別々に実行した有限例で、
  入力・選択肢・期待は上記のテストと `ContractChecks.lean` を参照。例えば混在回答、
  空回答、`が` / `が`、`ｶﾞ` / `ガ`、`①` / `1` を含む。これらの結果から、
  より広い文字集合や任意の配列に対する一致・受入を一般保証しない。
- **まだモデル化・確認していないこと**: 他の NFKC 文字・結合・Unicode property、
  JS 孤立サロゲート、疎配列・prototype・追加プロパティ、Unicode / JS 数値の全域照合、
  上部への対応。今後も書かない、製品が受け付けない、と決めたわけではない。実運用で
  どの入力が必要かは上の設計上の問いとして引き続き検討する。

`unmodeled` は Lean 側がその入力を記述できていないことを示し、TS の拒否・不明・
非選択を意味せず、一致に数えない。正規化後の選択回答が空なら、未対応の選択肢を
調べる前に TS と Lean は非選択とするので、Lean は `known none` になり得る。

`Ensemble/Flow/Properties.lean` の permission stall は dispatch の進行を扱い、
この回答解釈の仕様を定めていない。配送、環境変数、permission の最終決定、
UI、永続化、同じ barrel の他 export は承認された境界の外である。
