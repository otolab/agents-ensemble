# ADR 0095: builtin Pi worker の制限の層と承認エスカレーション

- Status: proposed
- Date: 2026-12-03
- Related: [Issue #997](https://github.com/otolab/agents-ensemble/issues/997)、[Issue #978](https://github.com/otolab/agents-ensemble/issues/978)、[Issue #994](https://github.com/otolab/agents-ensemble/issues/994)、[Issue #1000](https://github.com/otolab/agents-ensemble/issues/1000)、[ADR 0094](0094-builtin-pi-worker-permission-extension.md)

## Context

builtin Pi worker の動作を制限する仕組みが、複数の層に分かれて増えている。

- [ADR 0094](0094-builtin-pi-worker-permission-extension.md) で、`@gotgenes/pi-permission-system` を同梱した。この拡張は、tool 呼び出しを実行してよいかを実行前に判定する。
- #978 では、次の 2 つを予定している。
  - 実行中の書き込み範囲を OS で制限する `@yuru7/pi-sandbox` の同梱。
  - 子プロセスに渡す env の絞り込み。
- pi-sandbox は、範囲の強制に加えて、承認の仕組みも持つ。
  - sandbox に拒否された操作のやり直しや、書き込み範囲の拡大を承認する。
  - 承認の判定は、worker の中の別のモデル（auto-review）か、確認（`select`）で行う。
- pi-permission-system にも、`ask` になった操作をモデルなどの判定者に回す仕組み（authorizer chain）がある。
- #994 では、拡張の `select` による確認を、選択肢の意味に沿って答えられるようにする。
- ensemble の harness も、tool 名で ACP の permission 要求を自動判定するポリシーを持つ。ただしこれは ACP の worker 全般に向けたものである。builtin Pi worker の確認は拡張の `select` から来て、tool 名を持たないので、このポリシーでは判定されない。

その結果、判定を行う場所が複数ある。

- 実行前の判定を行う pi-permission-system。
- 再試行の承認とモデルによる判定を行う pi-sandbox。
- harness。
- conductor。
- オペレータ。

このままでは、どの判定が最終か、どの判定を上の段に上げるかが決まっていない。同じ操作に二重の確認が出るおそれもある。

検討した選択肢：

1. **拒否は確定、許可は委任**：どの段の拒否も確定とする。下の段は、上の段から委任された範囲でのみ自動で許可する。
2. **下から順に一段ずつ**：各段は `allow` / `deny` / `ask` のどれかを返し、`ask` は必ず一つ上の段へ渡す。
3. **重要度で振り分け**：操作の種類ごとに決める段を固定し、途中の段を飛ばしてよい。

オペレータの負担を増やさずに、各段の判断を順に積み上げる形を優先して、2 を選ぶ。

## Decision

### 判定は pi-permission-system に集める

worker の中での判定は、pi-permission-system だけが行う。

- **pi-sandbox は範囲の強制だけを担う。** 承認の判定はしない。
  - 承認モードは `allow-all` とする。
  - 範囲の外への操作の再試行と書き込み範囲の拡大は、pi-sandbox の tool の呼び出しとして表す。
  - その呼び出しが実行前に pi-permission-system の判定を受けることで、承認を代える。
- **モデルによる判定は、pi-permission-system の authorizer chain に置く。**
  - ensemble が判定者（link）を同梱し、`authorizerChain` で有効にする。
  - 判定に使うモデルは選べるようにする。
  - pi-sandbox の auto-review は使わない。
- **harness のポリシーは builtin Pi worker の承認の段に含めない。** builtin Pi worker の判定を設定できるようにする場合も、harness のポリシーとは別の設定とする。

### 段の順序

承認は次の 3 段で扱い、下から順に一段ずつ上げる。段を飛ばさない。

1. **pi-permission-system**：ポリシーで判定し、`ask` になったものは authorizer chain の判定者に回す。
2. **conductor**：`permission.pending` を受けて判断する。
3. **オペレータ**：conductor が Open Question で上げたものを判断する。

### 各段が返すもの

各段は `allow` / `deny` / `ask` のどれかを返す。この語彙は、pi-permission-system のポリシーと同じである。authorizer chain の判定者は `allow` / `deny` / `defer` を返すが、`defer` は `ask` にあたる。

- `allow` と `deny` は、その段で確定して worker に返る。
- `ask` は、判断できないもの、または自分の段で決めるべきでないものを、一つ上の段に渡す。
- 判断によって `deny` を返すのは、明らかなミスか攻撃に類する操作に限る。
  - それ以外は、拒否が妥当と考えた場合でも `deny` にせず、`ask` で上の段に渡す。拒否してよいかどうかの判断も、上の段に委ねる。
  - 利用者がポリシーファイルに明示した `deny` は、設定による確定である。上の制限の対象ではない。
- 最上段のオペレータは `allow` か `deny` を返す。conductor の `ask` は、Open Question でオペレータに上げることにあたる。

### オペレータに必ず上げる操作は定めない

conductor が単独で許可してはいけない操作を、仕組みとしては定めない。オペレータに上げるかどうかは conductor が判断する。判断の目安は conductor のプロンプトで与える。

- 指示した作業に付随する操作かどうか。
- 危険な操作かどうか。

### 層の役割

| 層 | 役割 |
|---|---|
| pi-permission-system | その tool 呼び出しを実行してよいかの判定（ポリシーと判定者） |
| pi-sandbox | 実行中にどこまで書き込めるかの強制（OS による） |
| env の絞り込み | 子プロセスに何を渡すか |
| ensemble の broker | 拡張の確認を conductor・オペレータに届け、答えを拡張に返す |

### 設定の正本

現時点では、制限の設定は各拡張の設定ファイルを正本とする。

- ensemble は、初回起動時に既定値を配置するだけで、利用者の編集を上書きしない。
- 層どうしで整合する既定値の組は、正本の文書で示す。
- 将来、ensemble の config に集約する可能性がある。

## Consequences

- 判定が 1 か所に集まるので、同じ操作に二重の確認が出ない。判定の記録も pi-permission-system の review log に集まる。
- pi-sandbox は `allow-all` で動くので、範囲の外への操作は pi-permission-system の判定だけで決まる。そのため次の 2 つが前提になる。#978 で pi-sandbox にパッチを当てる必要がある。
  - **範囲の外への再試行が、判定で区別できること。** 上流の pi-sandbox では、bash の再試行を `bash` の引数（`sandbox_permissions`）で指定する。pi-permission-system の bash の判定はコマンド文字列しか見ないので、この引数を区別できない。再試行を別の tool で要求させ、ポリシーで `ask` にできるようにする。
  - **書き込み範囲の拡大（`sandbox_grant_write`）を、ポリシーで `ask` にすること。**
- モデルによる判定の判定者を、自前で用意する必要がある。
  - 公式の `@gotgenes/pi-permission-model-judge` は、タイプミスしたパスを拒否するものである。汎用の判定には使えない。
  - pi-permission-system は、判定者の `allow` を、作業ディレクトリ外やパスに関わる操作では `defer` に下げる。ポリシーの外への許可は、モデルでは決まらず、conductor に届く。
- 判断による `deny` を、明らかなミスと攻撃に類するものに絞る。
  - 誤った拒否で worker の作業が止まることは減る。
  - その代わり、拒否寄りの判断も上の段に届き、conductor とオペレータが扱う件数は増える。
- 「明らかなミスか攻撃に類する」かどうかの判断は、判定者のモデルと conductor に任される。その目安は、判定者と conductor のプロンプトで与える。
- `ask` で上げるとき、下の段の判定材料も一緒に渡す必要がある。#994 で、conductor が選択肢を指定して答えられるようにする。
  - どの拡張の確認か。
  - 選択肢。
  - 判定者の判断と理由。
- オペレータへの Open Question（`yes_no` と `relatedPermissionId`）は、許可か拒否の二択である。拡張の選択肢（セッション単位の許可など）は選べない。オペレータまで選択肢を届けるには、Open Question の拡張が要る。
- オペレータに必ず上げる操作を定めないので、危険な操作の扱いは conductor の判断とプロンプトに依存する。
- 設定が拡張ごとのファイルに分かれたままなので、利用者が片方だけを変えると、層どうしの整合が崩れうる。正本の文書で、整合する組み合わせを示す。
- 次のものは、実装したときに正本の文書へ反映し、この ADR を accepted にする。
  - 未実装の層（pi-sandbox、env の絞り込み）。
  - 判定者。
  - #994。
  - 併存の検証（#1000）。
