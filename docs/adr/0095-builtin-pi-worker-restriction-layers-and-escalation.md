# ADR 0095: builtin Pi worker の制限の層と承認エスカレーション

- Status: proposed
- Date: 2026-12-03
- Related: [Issue #997](https://github.com/otolab/agents-ensemble/issues/997)、[Issue #978](https://github.com/otolab/agents-ensemble/issues/978)、[Issue #994](https://github.com/otolab/agents-ensemble/issues/994)、[ADR 0094](0094-builtin-pi-worker-permission-extension.md)

## Context

builtin Pi worker の動作を制限する仕組みが、複数の層に分かれて増えている。

- ensemble の harness は、tool 名による自動判定のポリシーを持つ。
- [ADR 0094](0094-builtin-pi-worker-permission-extension.md) で、実行前に tool 呼び出しの可否を判定する `@gotgenes/pi-permission-system` を同梱した。
- #978 では、意図しない逸脱の防止のため、実行中の書き込み範囲を OS で制限する未改変の `@yuru7/pi-sandbox` 0.5.0 を npm 依存として使う。原版は昇格再試行や grant の承認に `human` と、worker 内の別モデルによる `auto-review` 等を持つ。攻撃耐性や子プロセス env の絞り込みは目的としない。
- #994 では、拡張の `select` による確認を、選択肢の意味に沿って答えられるようにする。

その結果、1 つの操作の承認に、worker の中の拡張・harness のポリシー・conductor・オペレータの 4 者が関わる。どの判定が最終か、どの判定を上の段に上げるかが決まっていない。書き込み範囲のように複数の層が同じ対象を扱う部分もあり、設定ファイルも層ごとに分かれている。

検討した選択肢：

1. **拒否は確定、許可は委任**：どの段の拒否も確定とし、下の段は上の段から委任された範囲でのみ自動で許可する。
2. **下から順に一段ずつ**：各段は `allow` / `deny` / `ask` のどれかを返し、`ask` は必ず一つ上の段へ渡す。
3. **重要度で振り分け**：操作の種類ごとに決める段を固定し、途中の段を飛ばしてよい。

オペレータの負担を増やさずに、各段の判断を順に積み上げる形を優先して、2 を選ぶ。

## Decision

### 段の順序

承認は次の 4 段で扱い、下から順に一段ずつ上げる。段を飛ばさない。

1. **worker の中の拡張**：pi-permission-system のポリシー、pi-sandbox の `human` 確認など。
2. **harness のポリシー**：ensemble の自動判定。
3. **conductor**：`permission.pending` を受けて判断する。
4. **オペレータ**：conductor が Open Question で上げたものを判断する。

各段は `allow` / `deny` / `ask` のどれかを返す。pi-permission-system のポリシーと harness のポリシーが使っている語彙に、すべての段をそろえる。

- `allow` と `deny` はその段で確定し、worker に返る。
- `ask` は、判断できないもの、または自分の段で決めるべきでないものを、一つ上の段に渡す。
- 判断によって `deny` を返すのは、明らかなミスか攻撃に類する操作に限る。それ以外は、拒否が妥当と考えた場合でも `deny` にせず、`ask` で上の段に渡す。拒否してよいかどうかの判断も上の段に委ねる。
- 利用者がポリシーファイルに明示した `deny` は、設定による確定であり、上の制限の対象ではない。
- 最上段のオペレータは `allow` か `deny` を返す。conductor の `ask` は、Open Question でオペレータに上げることにあたる。
- pi-sandbox の原版にパッチを当てず、初回に `approvalMode: human` のみを配置する。昇格再試行と grant の確認は `select` と ACP を経て上の段へ渡す。既存設定は上書きせず、信頼された project 側の approval 設定も原版の優先順位に従う。利用者が `auto-review` 等を選んだ場合は、この段の方針に沿って conductor に渡る保証はない。

### オペレータに必ず上げる操作は定めない

conductor が単独で許可してはいけない操作を、仕組みとしては定めない。オペレータに上げるかどうかは conductor が判断する。判断の目安（指示した作業に付随する操作かどうか、危険な操作か）は conductor のプロンプトで与える。

### 層の役割

| 層 | 役割 |
|---|---|
| pi-permission-system | その tool 呼び出しを試してよいか（実行前の判定） |
| pi-sandbox | 実行中にどこまで書き込めるか（OS による強制） |
| ensemble の broker | 拡張の確認を conductor・オペレータに届け、答えを拡張に返す |

複数の層が同じ対象を扱う場合（書き込み範囲、bash の扱いなど）は、不要な確認の重複を減らすことを意図する。ただし現在の固定版と初回設定では、permission-system の surface / tool と sandbox の確認が重なりうる。確認削減のために利用者の設定を上書きしたり原版を改変したりせず、この現状を受容する。実測と保証しない範囲は [builtin Pi worker の動作制限](../builtin-pi-worker-restrictions.md) を参照する（[Issue #1000](https://github.com/otolab/agents-ensemble/issues/1000)）。

### 設定の正本

現時点では、制限の設定は各拡張の設定ファイルを正本とする。ensemble は初回起動時に既定値を配置するだけで、利用者の編集を上書きしない。層どうしで整合する既定値の組は、正本の文書で示す。将来、ensemble の config に集約する可能性がある。

## Consequences

- 初回配置の `human` では pi-sandbox の確認を上の段へ渡すため、自動審査より conductor の判断が増える。既存設定や信頼された project 設定で承認方式を変えた場合は、この経路を保証できない。
- 判断による `deny` を明らかなミスと攻撃に類するものに絞るので、誤った拒否で worker の作業が止まることは減る。その代わり、拒否寄りの判断も上の段に届き、conductor とオペレータが扱う件数は増える。
- 「明らかなミスか攻撃に類する」かどうかの判断は各段に任される。conductor の判断目安はプロンプトで与える。
- `ask` で上げるとき、下の段の判定材料（どの拡張の確認か、選択肢）を一緒に渡す必要がある。#994 で conductor が選択肢を指定して答えられるようにする。
- オペレータへの Open Question（`yes_no` と `relatedPermissionId`）は許可か拒否の二択で、拡張の選択肢（セッション単位の許可など）を選べない。オペレータまで選択肢を届けるには、Open Question の拡張が要る。
- オペレータに必ず上げる操作を定めないので、危険な操作の扱いは conductor の判断とプロンプトに依存する。
- 設定が拡張ごとのファイルに分かれたままなので、利用者が片方だけを変えると層どうしの整合が崩れうる。正本の文書で、整合する組み合わせを示す。
- 合意と実装・検証の状況を確認してから、この ADR の status を判断する。pi-sandbox の受容する限界は [sandbox の限界](../builtin-pi-worker-security-limits.md) に示す。
