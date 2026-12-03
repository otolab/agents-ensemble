# ADR 0095: builtin Pi worker の制限の層と承認エスカレーション

- Status: proposed
- Date: 2026-12-03
- Related: [Issue #997](https://github.com/otolab/agents-ensemble/issues/997)、[Issue #978](https://github.com/otolab/agents-ensemble/issues/978)、[Issue #994](https://github.com/otolab/agents-ensemble/issues/994)、[ADR 0094](0094-builtin-pi-worker-permission-extension.md)

## Context

builtin Pi worker の動作を制限する仕組みが、複数の層に分かれて増えている。

- ensemble の harness は、tool 名による自動判定のポリシーを持つ。
- [ADR 0094](0094-builtin-pi-worker-permission-extension.md) で、実行前に tool 呼び出しの可否を判定する `@gotgenes/pi-permission-system` を同梱した。
- #978 では、実行中の書き込み範囲を OS で制限する `@yuru7/pi-sandbox` の同梱と、子プロセスに渡す env の絞り込みを予定している。pi-sandbox は、拒否された操作をやり直すときの承認を、worker の中で別のモデル（auto-review）に判定させる仕組みを持つ。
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

1. **worker の中の拡張**：pi-permission-system のポリシー、pi-sandbox の auto-review など。
2. **harness のポリシー**：ensemble の自動判定。
3. **conductor**：`permission.pending` を受けて判断する。
4. **オペレータ**：conductor が Open Question で上げたものを判断する。

各段は `allow` / `deny` / `ask` のどれかを返す。pi-permission-system のポリシーと harness のポリシーが使っている語彙に、すべての段をそろえる。

- `allow` と `deny` はその段で確定し、worker に返る。
- `ask` は、判断できないもの、または自分の段で決めるべきでないものを、一つ上の段に渡す。
- 判断によって `deny` を返すのは、明らかなミスか攻撃に類する操作に限る。それ以外は、拒否が妥当と考えた場合でも `deny` にせず、`ask` で上の段に渡す。拒否してよいかどうかの判断も上の段に委ねる。
- 利用者がポリシーファイルに明示した `deny` は、設定による確定であり、上の制限の対象ではない。
- 最上段のオペレータは `allow` か `deny` を返す。conductor の `ask` は、Open Question でオペレータに上げることにあたる。
- pi-sandbox の auto-review も同じ原則に従う。上流の auto-review は DENY で確定させるので、#978 で固定版にパッチを当て、明らかなミスか攻撃に類する操作だけを `deny` とし、それ以外の DENY は `ask` として扱う。auto-review の判定は worker の中で行われるため、`ask` にするときは判定の結果と理由を一緒に渡す。

### オペレータに必ず上げる操作は定めない

conductor が単独で許可してはいけない操作を、仕組みとしては定めない。オペレータに上げるかどうかは conductor が判断する。判断の目安（指示した作業に付随する操作かどうか、危険な操作か）は conductor のプロンプトで与える。

### 層の役割

| 層 | 役割 |
|---|---|
| pi-permission-system | その tool 呼び出しを試してよいか（実行前の判定） |
| pi-sandbox | 実行中にどこまで書き込めるか（OS による強制） |
| env の絞り込み | 子プロセスに何を渡すか |
| ensemble の broker | 拡張の確認を conductor・オペレータに届け、答えを拡張に返す |

複数の層が同じ対象を扱う場合（書き込み範囲、bash の扱いなど）は、同じ操作に二重の確認が出ないよう、既定の設定を組み合わせて整える。

### 設定の正本

現時点では、制限の設定は各拡張の設定ファイルを正本とする。ensemble は初回起動時に既定値を配置するだけで、利用者の編集を上書きしない。層どうしで整合する既定値の組は、正本の文書で示す。将来、ensemble の config に集約する可能性がある。

## Consequences

- 段を飛ばさないので、pi-sandbox の auto-review が `ask` にした操作は必ず conductor を通る。conductor の負担は auto-review が `allow` にしたものの分だけ減る。
- 判断による `deny` を明らかなミスと攻撃に類するものに絞るので、誤った拒否で worker の作業が止まることは減る。その代わり、拒否寄りの判断も上の段に届き、conductor とオペレータが扱う件数は増える。
- 「明らかなミスか攻撃に類する」かどうかの判断は各段（auto-review のモデル、conductor）に任される。その目安は、auto-review のプロンプトと conductor のプロンプトで与える。
- `ask` で上げるとき、下の段の判定材料（どの拡張の確認か、選択肢、auto-review の結果と理由）を一緒に渡す必要がある。#994 で conductor が選択肢を指定して答えられるようにする。
- オペレータへの Open Question（`yes_no` と `relatedPermissionId`）は許可か拒否の二択で、拡張の選択肢（セッション単位の許可など）を選べない。オペレータまで選択肢を届けるには、Open Question の拡張が要る。
- オペレータに必ず上げる操作を定めないので、危険な操作の扱いは conductor の判断とプロンプトに依存する。
- 設定が拡張ごとのファイルに分かれたままなので、利用者が片方だけを変えると層どうしの整合が崩れうる。正本の文書で、整合する組み合わせを示す。
- 未実装の層（pi-sandbox、env の絞り込み、#994）は、実装したときに正本の文書へ反映し、この ADR を accepted にする。
