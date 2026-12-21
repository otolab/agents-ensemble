# 回答解釈：現行挙動と今後の検討（#1311）

[対応表](../BRIDGE.md) · [下部](../Packages/core/src/escalation/Contract.lean) · [局所検査](../Packages/core/src/escalation/ContractChecks.lean) · [Issue #1311](https://github.com/otolab/agents-ensemble/issues/1311)

> **後続見直し中:** 以下は旧下部 `7bfca8e42efb6dffa9ed5abde44d93755eda3d2f` に
> 対する記録であり、Lean の定義名・モデル化範囲・有限照合を現行下部の説明として
> 読まない。現行下部は入力・結果の制約と条件付きの約束を分け、具体的な意味関係を
> 未記述とする。旧観測・人の判断・設計上の問いは残す。対応表の更新と新しい
> TS 照合は後続の別変更で行う。

`packages/core/src/escalation/index.ts` の `parseYesNoAssent` と
`parseChoiceSelection` を対象とする。旧下部は、テスト先行版を出発点とし、
オペレータの指示により**現行 TS の振る舞いを記述する**。これは振る舞いを
理想として是認することでも、A/B の裁定でもない
（[進め方の記録](https://github.com/otolab/agents-ensemble/issues/1311#issuecomment-7863529653)）。
上部外形への対応・置き換えは未接続であり、ここに中間の結論や証明はない。

## 検討すべき事柄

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
`observed behavior requiring design review`。対応する有限例を `ContractChecks.lean`
に並べる。版1bの期待を付けた12例が TS 上で意図的に失敗した段階は
`58db1af5`、現行挙動に期待を更新した段階は `c0ffb7fc`。
[入力・旧期待・実際の結果](https://github.com/otolab/agents-ensemble/issues/1311#issuecomment-7863544954)
を参照。テストは戻り値を確認するもので、分岐到達やテストの有効性全般、
実装とモデルの全域一致を示さない。

## 範囲と未接続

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
