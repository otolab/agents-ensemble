# 回答解釈：現行挙動と今後の検討（#1311）

[対応表](../BRIDGE.md) · [下部](../Packages/core/src/escalation/Contract.lean) · [局所検査](../Packages/core/src/escalation/ContractChecks.lean) · [Issue #1311](https://github.com/otolab/agents-ensemble/issues/1311)

## 現行下部と照合の範囲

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
