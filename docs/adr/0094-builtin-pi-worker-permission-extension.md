# ADR 0094: builtin Pi worker の tool permission

- Status: proposed
- Date: 2026-12-02
- Related: [Issue #973](https://github.com/otolab/agents-ensemble/issues/973)

## Context

Pi CLI 自体は tool 実行を permission で制限しない。builtin Pi worker は追加設定なしで制限を利用できる必要がある。一方、利用者の `settings.json` は保持し、agentDir に配置した他の拡張を引き続き使えるようにする。conductor と BYO Pi は別の runtime であり、今回の対象ではない。

## Decision

builtin worker に `@gotgenes/pi-permission-system` の固定版を依存として同梱する。CLI の `-e` でエントリを直接指定し、利用者の設定に必須拡張の登録を委ねない。`--no-extensions` は使わない。初回起動時に agentDir の拡張設定がなければ、全 tool を `ask` とする最小ポリシーをコピーし、既存ファイルは変更しない。

`ask` は ACP permission 要求として conductor に渡す。自動判断を含む ensemble の既存フローを使い、毎回オペレータの承認を求めるとは限らない。ポリシーは配置先のファイルで変更でき、必須拡張を読み込まない runtime が必要な場合は BYO Pi を使う。

## Consequences

- 通常の `ask` select では拡張の選択肢すべてが ACP `allow_once` kind として渡される。ensemble の通常 deny は reject kind を選ばず `selected: deny` を返し、固定版 adapter が無効 ID を cancelled に変換し、live dialog の拡張が `undefined` を deny と扱うことに依存する。明示 `No` の selected と ACP cancelled は別の outcome であり、kind だけを意味上の承認と同一視しない。固定版の adapter・Pi CLI・拡張を更新するときは、通常 deny、明示 No、cancelled、未知 ID の結果と tool 未実行を `pi-permission-worker.integration.test.ts` で再確認する。abort 済み signal 等の全競合を保証するものではない。
- 固定版の拡張と依存は install 時に取得されるが、実行時に拡張を取得する必要はない。拡張は利用者権限で動き、他の拡張を隔離する sandbox ではない。
- 全 tool が既定で ask になるため、確認の負荷が増える。project policy の適用は Pi の project trust に従う。
- 別パスに同一拡張を追加すると二重に読み込まれ、確認の重複や command 名の変更が生じ得る。重複時の扱いは実機検証を踏まえて別途判断する。
