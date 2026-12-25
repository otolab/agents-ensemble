# ADR 0093: Pi ACP usage と BYO の Pi CLI 更新

- Status: accepted
- Date: 2026-12-02
- Supersedes: [ADR 0069](0069-pi-acp-version-split-for-byo-compatibility.md)
- Related: [Issue #966](https://github.com/otolab/agents-ensemble/issues/966)

## Context

Pi worker の usage 集計には ACP adapter による turn ごとの報告が必要である。上流 `pi-acp@0.0.33` と `0.0.35` は必要な usage を返さない。fork の上流との差は、実行コードでは assistant message の usage 集約・turn の reset・prompt 応答への usage 追加とその部分報告 metadata であり、package 名・版・公開先とテストにも差がある（[tarball 調査](https://github.com/otolab/agents-ensemble/issues/966#issuecomment-7333465412)）。`@otolab/pi-acp@0.0.35-otolab.0` は複数 message の値を集約するが、実 Pi CLI が provider 未報告を 0 で表現する場合にも ACP usage を返し、未報告と報告された 0 を区別できない。`otolab.1` は全 0 を未測定と扱うが、reasoning のみ非 0 の場合も未測定に分類する。

ADR 0069 は BYO の Pi CLI 0.80.6 互換のため adapter を分けた。実 CLI 0.80.6 と `otolab.0` では `get_available_thinking_levels` RPC がなく `session/new` が失敗し、`session/load` も失敗した。同じ実 CLI と `0.0.33` は new / load が成功し、実 CLI 1.6.1 と `otolab.0` では両方成功した。operator は inq-2 で BYO CLI を更新する方針を選択した。

## Decision

- inq-5 の operator 指示と差分確認後の conductor 採用判断により、builtin と BYO に `@otolab/pi-acp@0.0.35-otolab.2` を同じ版の npm alias として同梱し、既存の dependency 解決名、builtin wrapper と BYO の PATH 上の Pi CLI 解決を維持する。custom 外部 adapter の経路は変えない。
- BYO は新しい Pi CLI を必要とする。1.6.1 を検証・推奨版とし、旧 CLI のための fork 互換改修は行わない。0.81.0 に RPC が存在することだけをもって最低対応版とは定めない。
- operator の inq-4（keep-metadata）により、adapter 報告値の集計を保証範囲とする。全 usage が未報告なら推定する。fork は明示全 0 も未報告と同様に扱い推定化し、部分報告は過少集計となりうる。この既知制約を受容し、部分 message の `_meta.piAcp` を検証した optional 情報として実行中の record に保持する。metadata 不在から完全性を推定せず、集計方法・summary・TTY は変更しない。個別 usage round や `piAcp` の永続化・再起動後の復元は今回追加しない。[#965](https://github.com/otolab/agents-ensemble/issues/965) は Issue session の run 単位の集計 group を best effort で保存するが、個別 round や `piAcp` は保存・復元しない。保存履歴・export から部分報告の有無は特定できない。
- upstream に必要な usage と欠落保持が備わり、両 runtime で互換性を確認できた時点で upstream package への復帰を検討する。

## Consequences

- BYO の既存利用者は Pi CLI の更新が必要になる。PATH の先頭に別の旧 `pi` がある場合は更新した executable を選ぶ必要がある。builtin は同梱 Pi CLI を使う。
- 両 adapter は同じ版を使うが HOME、session map と認証の runtime ごとの境界は維持する。外部 adapter の custom 指定は Pi preset と異なり preset 固有の model 注入などを受けない。
- `otolab.2` は `otolab.1` と異なり、reasoning のみ非 0 の message を測定済みと判定し `thoughtTokens` に反映する。全 0 の制約や完全性・集計方針は変わらない。registry の tarball / integrity / bin と loopback fixture で検証した。fixture の既知値と実 provider の実測を混同しない。
- 部分報告と完全性の ensemble 側の集計・表示、および保存履歴・export との関係は [#969](https://github.com/otolab/agents-ensemble/issues/969) で検討する。fork 側の全 0 の識別は operator 管轄である。Pi usage の provenance 契約は provider ごとに異なりうるため、一部の副作用だけを一般化しない。

## 追記（#1391）

検証・推奨版は 1.11.0 へ更新済みである（Issue #1391）。本文の決定履歴は当時のまま残す。
