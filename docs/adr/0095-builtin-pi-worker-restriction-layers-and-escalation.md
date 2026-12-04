# ADR 0095: builtin Pi worker の制限の層と承認エスカレーション

- Status: proposed
- Date: 2026-12-03
- Related: [Issue #997](https://github.com/otolab/agents-ensemble/issues/997)、[Issue #978](https://github.com/otolab/agents-ensemble/issues/978)、[Issue #994](https://github.com/otolab/agents-ensemble/issues/994)、[Issue #1000](https://github.com/otolab/agents-ensemble/issues/1000)、[Issue #1003](https://github.com/otolab/agents-ensemble/issues/1003)、[ADR 0094](0094-builtin-pi-worker-permission-extension.md)

## Context

builtin Pi worker の動作を制限する仕組みが、複数の層に分かれて増えている。

- [ADR 0094](0094-builtin-pi-worker-permission-extension.md) で、`@gotgenes/pi-permission-system` を同梱した。この拡張は、tool 呼び出しを実行してよいかを実行前に判定する。`ask` になった操作をモデルなどの判定者に回す仕組み（authorizer chain）も持つ。
- #978 で、実行中の書き込み範囲を OS で制限する `@yuru7/pi-sandbox` 0.5.0 を、未改変の npm 依存として読み込んだ。目的は意図しない逸脱の防止で、攻撃への防御や子プロセスの env の絞り込みは目的としない。
  - pi-sandbox は、範囲の強制に加えて承認の仕組みも持つ。sandbox に拒否された操作の隔離外での再試行（`bash` などの `sandbox_permissions` 引数）と、書き込み範囲の拡大（`sandbox_grant_write`）を承認する。
  - 承認方式は `human`（確認の `select`）、`auto-review`（worker の中の別のモデル）などから選ぶ。原版の既定は `auto-review`。
- #994 で、拡張の `select` による確認を、選択肢の意味に沿って答えられるようにした。
- ensemble の harness も、tool 名で ACP の permission 要求を自動判定するポリシーを持つ。ただしこれは ACP の worker 全般に向けたものである。builtin Pi worker の確認は拡張の `select` から来て、tool 名を持たないので、このポリシーでは判定されない。

その結果、判定を行う場所が複数ある。

- 実行前の判定を行う pi-permission-system（ポリシーと判定者）。
- 隔離外での再試行と書き込み範囲の拡大を承認する pi-sandbox。
- conductor。
- オペレータ。

このままでは、どの判定が最終か、どの判定を上の段に上げるかが決まっていない。

検討した選択肢：

1. **拒否は確定、許可は委任**：どの段の拒否も確定とする。下の段は、上の段から委任された範囲でのみ自動で許可する。
2. **下から順に一段ずつ**：各段は `allow` / `deny` / `ask` のどれかを返し、`ask` は必ず一つ上の段へ渡す。
3. **重要度で振り分け**：操作の種類ごとに決める段を固定し、途中の段を飛ばしてよい。

オペレータの負担を増やさずに、各段の判断を順に積み上げる形を優先して、2 を選ぶ。

## Decision

### worker の中の判定の分担

- **pi-permission-system は、tool 呼び出しを実行してよいかを判定する。**
  - ポリシーで `allow` / `deny` / `ask` を決める。
  - モデルによる判定は、pi-permission-system の authorizer chain だけに置く。ensemble が判定者（link）を用意する（#1003）。
- **pi-sandbox は、範囲の強制と、隔離の外に出ることの確認を担う。**
  - 原版にパッチを当てない。
  - ensemble は初回に承認方式 `human` だけを配置する。隔離外での再試行と書き込み範囲の拡大の確認は、`select` と ACP を経て conductor に届く。
  - pi-sandbox の `auto-review` は使わない。隔離の外に出るかどうかは、モデルではなく conductor 以上で決める。
- **harness のポリシーは builtin Pi worker の承認の段に含めない。** builtin Pi worker の判定を設定できるようにする場合も、harness のポリシーとは別の設定とする。

### 段の順序

承認は次の 3 段で扱い、下から順に一段ずつ上げる。段を飛ばさない。

1. **worker の中の拡張**：pi-permission-system のポリシーと判定者。pi-sandbox の `human` 確認は、この段で判定せずに上へ渡す（`ask` にあたる）。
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
| pi-sandbox | 実行中にどこまで書き込めるかの強制（OS による）と、隔離の外に出ることの確認 |
| ensemble の broker | 拡張の確認を conductor・オペレータに届け、答えを拡張に返す |

### 設定の正本

現時点では、制限の設定は各拡張の設定ファイルを正本とする。

- ensemble は、初回起動時に既定値を配置するだけで、利用者の編集を上書きしない。
- 層どうしで整合する既定値の組は、正本の文書で示す。
- 将来、ensemble の config に集約する可能性がある。

## Consequences

- 隔離の外に出る操作は、モデルの判定を経ず、必ず conductor に届く。conductor の判断は増えるが、自動審査で隔離が外れることはない。
- 隔離外での再試行は、2 つの拡張の確認を順に受けうる。
  - pi-permission-system の `bash` の判定はコマンド文字列だけを見て、`sandbox_permissions` 引数を区別しない。
  - そのため `bash` のポリシーが `ask` なら、再試行では pi-permission-system の確認と pi-sandbox の確認が続けて conductor に届く。`bash` が `allow`（または判定者の `allow`）なら、pi-sandbox の確認だけが届く。
  - 前者は二重の確認だが、問う内容（コマンドを実行してよいか、隔離の外で実行してよいか）が異なるので受け入れる。#1000 の結合テストで、この順序と回数を確かめた。
- `sandbox_grant_write` も tool の呼び出しなので、pi-permission-system の判定を受けた後に pi-sandbox の確認が出る。
  - 既定のポリシー（すべて `ask`）では、pi-permission-system が作業ディレクトリ外への操作を、外部ディレクトリの確認と tool の確認の 2 回に分けて問う。そのため grant 1 回で確認が 3 回届く。
  - 作業ディレクトリ外への書き込みも、pi-permission-system の確認を 2 回受けた後で sandbox に拒否されうる。#1000 の fixture（外への write → grant → write）では、確認が計 7 回届いた。
  - 確認を減らすために利用者の設定を上書きしたり、原版を改変したりはしない。判定者（#1003）を接続しても、作業ディレクトリ外の操作は判定者の `allow` が `defer` に下がるので、これらの確認は減らない。
  - 実測の範囲と保証しない範囲は、[builtin Pi worker の動作制限](../builtin-pi-worker-restrictions.md) に示す。
- 既存設定や信頼された project 設定で pi-sandbox の承認方式を変えた場合は、隔離の外に出る操作が conductor を通る保証はない。pi-sandbox の受け入れる限界は [sandbox の限界](../builtin-pi-worker-security-limits.md) に示す。
- モデルによる判定の判定者を、自前で用意する必要がある（#1003）。
  - 公式の `@gotgenes/pi-permission-model-judge` は、タイプミスしたパスを拒否するものである。汎用の判定には使えない。
  - pi-permission-system は、判定者の `allow` を、作業ディレクトリ外やパスに関わる操作では `defer` に下げる。ポリシーの外への許可は、モデルでは決まらず、conductor に届く。
- 判断による `deny` を、明らかなミスと攻撃に類するものに絞る。
  - 誤った拒否で worker の作業が止まることは減る。
  - その代わり、拒否寄りの判断も上の段に届き、conductor とオペレータが扱う件数は増える。
- 「明らかなミスか攻撃に類する」かどうかの判断は、判定者のモデルと conductor に任される。その目安は、判定者と conductor のプロンプトで与える。
- `ask` で上げるとき、下の段の判定材料（どの拡張の確認か、選択肢、判定者の判断と理由）も一緒に渡す必要がある。
- オペレータへの Open Question（`yes_no` と `relatedPermissionId`）は、許可か拒否の二択である。拡張の選択肢（セッション単位の許可など）は選べない。オペレータまで選択肢を届けるには、Open Question の拡張が要る。
- オペレータに必ず上げる操作を定めないので、危険な操作の扱いは conductor の判断とプロンプトに依存する。
- 設定が拡張ごとのファイルに分かれたままなので、利用者が片方だけを変えると、層どうしの整合が崩れうる。正本の文書で、整合する組み合わせを示す。
- 併存の検証（#1000）は終えた。判定者の組み込み（#1003）を終えたら、正本の文書へ反映し、この ADR を accepted にする。
