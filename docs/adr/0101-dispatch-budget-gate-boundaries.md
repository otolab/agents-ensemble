# ADR 0101: dispatch budget 訂正と gate の終了境界

- Status: proposed
- Date: 2026-12-11
- Related: [Issue #1172](https://github.com/otolab/agents-ensemble/issues/1172), [ADR 0098](0098-reconnect-batch-recovery.md), [ADR 0099](0099-interrupt-dispatch-reordering.md)

## Context

中断による順番入替は retry budget を消費しない一方、既に計上した対象 attempt の訂正と gate の寿命が上部契約で区別できなかった。通常 batch の完了による gate 除去も、中断の計上除外や明示 reconnect の reset とは異なる。これは将来契約の判断であり、現行 runtime の実装を意味しない。

## Decision

- [inq-1](https://github.com/otolab/agents-ensemble/issues/1172#issuecomment-7609895438): budget は訂正後の有効消費。因果確認済みの対象 attempt に同一世代の未訂正計上があれば１単位だけ除外し、未計上・訂正済みは減らさず、先行消費や他 batch を保持する。
- [inq-2](https://github.com/otolab/agents-ensemble/issues/1172#issuecomment-7609937314): 対象１単位の訂正によって閾値条件が成立しなくなった対象 budget gate を解除し、必要な通知訂正を要求する。確認だけでは解除しない。他の停止・hold・順序を保つ。通知要求は訂正完了ではない。訂正前から閾値未満で残る別の復旧停止はこの解除根拠と同一視しない。
- [inq-3: finish_release](https://github.com/otolab/agents-ensemble/issues/1172#issuecomment-7610121851): 相関済み正常完了で normal batch が終了するとき、対象の budget gate だけを除去する。計上・世代・charge・結果履歴は減らさず、他 batch と他の停止を保持する。durable の ack 待ち、failed / unknown、中断保持には適用しない。これは reset や計上除外ではない。
- [inq-4 `active_operation`](https://github.com/otolab/agents-ensemble/issues/1172#issuecomment-7610380312): 現行の send lease 中に始まる automatic reconnect を対象・attempt・generation・operation に相関し、send と reconnect の結果を別々に受理する。未完了なら send 決着時に lease を引き継ぐ。自動成功で budget を明示 reset せず、開始登録を新たな開始 action として二重実行しない。独立・明示 reconnect は維持する。
- [inq-5 `typed_restore`](https://github.com/otolab/agents-ensemble/issues/1172#issuecomment-7610615572): 保存 I/O・確認・検証・各 owner への組立と完了までの dispatch 抑止は実行層の調整役が担う。各 owner に必要な確認済み型付き情報を渡し、未知と空を区別する。不足時は再開せず、snapshot の再適用と stale 世代を拒否する。正本を重複させず、保存成功を仮定しない。
- [inq-6 `conservative`](https://github.com/otolab/agents-ensemble/issues/1172#issuecomment-7610721918): cancel 成功 return だけでは因果を確認しない。不明なら対象付き warning を要求し、charge・lease・先行責務を保持して terminal 結果を待つ。API 不在 / rejection と因果不明は区別し、因果不明の cancelled は unknown として recovery / 停止を保つ。正常完了は受理し、先行明示 hold 解除は戻さず、遅い fallback で既受理結果を上書きしない。即時再送・除外は保証せず、新 timeout を設けない。

## Consequences

上部は normal / durable の寿命を区別し、相関済み完了の履歴を保持する。ADR 0098 の Issue workflow 全般に関する ack 記述と、ここでの scope / workflow の具体的対応は未接続であり、durable ack の省略は認めない。計上 owner からの根拠と中断の因果確認は別であり、正しい根拠の供給・一回性と実行層への接続が必要。保存・通知受領・外部副作用や最終配信は保証しない。inq-4 の実行時 ID 供給・実開始との整合・両結果の配送と観測は未接続。inq-5 の部分的な Lean 組立候補は owner への実 commit・保存確認・barrier 消費・通常再開を実装しない。freshness の保存と部分失敗後の回復も未接続。process 内 Map / TTL を永続 snapshot と見なさない。inq-6 の原因分類・warning の実受領・terminal 結果の相関は実行層へ未接続で、因果不明や結果未着では停止し得る。
