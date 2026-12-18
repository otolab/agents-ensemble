# ADR 0106: 自律ターン reset の制御境界と停止確認

- Status: accepted
- Date: 2026-12-18
- Related: [Issue #1275 の判断](https://github.com/otolab/agents-ensemble/issues/1275#issuecomment-7832225013), [ADR 0105](0105-autonomous-turn-limit-graceful-down.md)

## Context

ADR 0105 の「backend invocation の確認」は、operator 入力を Agent に渡す制御上の区切りについての判断である。provider の受理や実行を確認できることまで要求する読み方は、採用した意図より強い。また、停止応答の terminal 種別と接続 close の確認条件が残っていた。

この ADR はその二点を明確にする。ADR 0105 の他の判断と、現行 runtime の実装状況を変えるものではない。

## Decision

operator 入力に対する reset は、入力を Agent に渡す制御上の区切りであり、provider の受理・実行・配送成功の証明ではない。送信前 marker だけでは確定せず、明示的な `not-invoked` は reset しない。送信に進んだ operator 応答は、成功・失敗・結果不明にかかわらず reset し、加算しない。結果不明を未実行や配送成功とみなさない。直列性と結果分類を使い、結果反映時に reset を適用できる。実行中に暫定 reset する場合は、未確認値で別 dispatch を開始せず、`not-invoked` なら元の値を維持する。

進行中業務ラウンドへの停止 prompt は、通常の `end_turn` を停止応答の確認とする。送信失敗、取消、未知やその他の未確認 terminal を成功にしない。停止対象のラウンドがないこと自体は失敗ではないが、接続を閉じる処理は必要である。接続 close の確認は停止応答とは別に扱い、応答だけから process 終了を推論しない。子 process を含む完全停止の保証は追加しない。

## Consequences

ADR 0105 の reset の適用条件と、未確認の場合の説明は上記の制御境界で読む。必要な結果分類が既存 API から得られることや、これらの終了制御が実装済みであることは、この判断だけでは示さない。分類できない場合は推測せず Issue に返す。
