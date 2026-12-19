# 回答解釈：現行挙動と今後の検討（#1311）

[対応表](../BRIDGE.md) · [下部](../Packages/core/src/escalation/Contract.lean) · [局所検査](../Packages/core/src/escalation/ContractChecks.lean) · [Issue #1311](https://github.com/otolab/agents-ensemble/issues/1311)

`packages/core/src/escalation/index.ts` の `parseYesNoAssent` と
`parseChoiceSelection` を対象とする。下部は今回、テスト先行版を出発点とし、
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

- **モデルにある範囲**: 密な通常配列、ASCII、限定した日本語、全角 ASCII、
  丸数字 1–20、半角カ行・対応する濁点など。詳細は `Contract.lean` の
  `compatibilityChars` / `composeKana`。この範囲全体を TS と照合したわけではない。
- **まだ**: 他の NFKC 文字・結合・Unicode property、JS 孤立サロゲート、疎配列・
  prototype・追加プロパティ、Unicode / JS 数値の全域照合、上部への対応。
  正規化不能な値を含む通常の非空入力では `unmodeled` を返し、TS の非選択や
  不明として一致に数えない。
- **書かない案（未承認）**: Unicode 全文字・全バージョンや、特殊な JS 配列の
  忠実な再現を今回の試行から除く案。具体的な必要範囲とともに人の承認を要する。
  既定の対象外ではない。空入力の TS における即時拒否は、未対応の選択肢があっても
  先に評価するため `known none` になり得る。

`Ensemble/Flow/Properties.lean` の permission stall は dispatch の進行を扱い、
この回答解釈の仕様を定めていない。配送、環境変数、permission の最終決定、
UI、永続化、同じ barrel の他 export は承認された境界の外である。
