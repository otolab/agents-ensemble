# ADR 0097: operator report の retry 期限を失敗の観測時に決める

- Status: accepted
- Date: 2026-12-07
- Related: [Issue #1029](https://github.com/otolab/agents-ensemble/issues/1029), [方針の決定](https://github.com/otolab/agents-ensemble/issues/1029#issuecomment-7469590597), [実装 Issue #1043](https://github.com/otolab/agents-ensemble/issues/1043), [ADR 0081](0081-operator-watch-pending-report-handoff.md), [ADR 0083](0083-operator-agent-session-report-scheduling.md), [ADR 0096](0096-operator-local-cores-and-send-boundary.md)

## Context

operator-agent の report が送信未完了になったとき、現行 runner は保存用に `Date.now() + 5_000` を決める。保存後、queue の `requeue` は別途 `clock.now() + 5_000` を決める。保存時のロック待ちなどにより、両者の期限には差が生じうる。

周期 refresh 後の queue 内 event は保存された期限で上書きされる。選択は event の期限を読み、起床時刻の計算は event の期限と `retryReadyAtById` の大きい方を読むため、「大きい方が実効期限」とは言えない。[#859](https://github.com/otolab/agents-ensemble/issues/859) の制御した probe では refresh と別 session の poll を挟むと、queue / watch-pool 層で保存期限に基づく選択が観測された。runner 全体での到達性は未検証であり、実害が出た報告もない。

ADR 0096 は、この二つの期限を同一にするか、片方を正本とするかを決めないまま記録した。今回の判断は後の決定であり、当時の記録は変更しない。

## Decision

- runner が report の送信未完了を観測した時点で、注入された clock を使って `retryReadyAt` を一度だけ計算する。同じ絶対時刻を watch pool の永続保存と queue に渡し、保存にかかった時間は加算しない。
- 利用者への時間の保証は、失敗の観測から5秒未満では再送しないという下限とする。hold や他 batch の優先などで遅れることがあり、再送時刻の上限は保証しない。
- 再起動後も保存された期限を使う。期限が過ぎていれば再送可能とし、起動時から5秒を数え直さない。他の選択条件や hold は引き続き適用する。
- 同一 session の batch・FIFO と frozen retry の ID / membership / payload を維持する。at-least-once の契約と重複配送の可能性も変えない。

期限の計算と保存・queue への同一値の受け渡しは runner が担う。選択、起床、refresh がその期限と整合するために必要な実行層の接続は、実装時に調査・検証する。`retryReadyAtById` を残すか、古い内容の reconcile をどう扱うか、`requeue` の API と他の呼び出し元への影響は、この判断では決めない。

次の案は採らない。

- 現状のまま「大きい方が実効」と文書化する案。選択と起床時刻の読み方が揃っておらず、その説明どおりには動かない。
- queue で期限を決め、その値を保存側に渡す案。保存より先に queue が進み、保存に失敗すると両者が食い違いうる。

## Consequences

失敗から待つ期間に、保存のロック待ちは加わらない。再起動後も元の期限を引き継ぐ一方、期限到達は実際の選択や送信完了を保証しない。既存の重複配送や外部副作用の重複可能性も解消しない。

これは合意済みの方針であり、現行 runtime が実装済みであることを意味しない。[#1043](https://github.com/otolab/agents-ensemble/issues/1043) で runner から保存・再照合・選択までの決定的なテストを含めて実装し、`retryReadyAtById` の役割、保存より古い reconcile の可能性、`requeue` の他の呼び出し元を調べる。保存遅延、期限境界、再起動後も検証する。

[conductor dispatch lifecycle](../conductor-dispatch-lifecycle.md) の「report 未完了 → retry」は現行動作を記述している。この ADR の文書 PR では実装済みの動作に書き換えず、#1043 の実装と同じ PR で更新する。それまでは期限の二重計算と、選択・起床の読み方の差が残る。
