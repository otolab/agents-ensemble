# ADR 0104: 席の会話へのターンを直列に呼び出す

- Status: proposed
- Date: 2026-12-17

## Context

[ADR 0102](0102-uppermost-contract-structure.md) は runtime に送ったターンの返却を扱うが、呼出しに先立つ一会話の直列性を明記していない。[ADR 0103](0103-core-seats-and-records.md) の席への入力を配線するとき、直前の操作結果だけでは、先の send が返る前の重ね呼びを防げない。

## Decision

runtime について、一つの会話は一ターンずつ進むことを前提とする。Ensemble は、同じ席の同じ会話に対し、一つのターンの send が返るまで次のターンの send を呼ばず、この前提を守る。これは送信の必要条件であり、条件成立時の送信を義務づけない。

ターンの終わりは、対象 send 呼出しの返却で区切る。成功・失敗・結果不明の返却は終結であり、返却の有無そのものが不明な場合は終結ではない。取消操作の返却は対象 send の返却ではない。[ADR 0099](0099-interrupt-dispatch-reordering.md) のとおり、対象を照合した send 自体の cancelled 返却は終結である。

自動 reconnect は進行中の send に対する制御操作で、新しいターンでも send の返却でもない。reconnect が成功しても、先の send が返るまでは次の send をしない。先の send の返却後、他の条件も満たして同じ batch を復旧送信する場合、その send は新しいターンである（[ADR 0098](0098-reconnect-batch-recovery.md)）。

## Consequences

配線では、直前の操作結果の3状態と、引渡しが未終結かを別に調べる。single lease は直列性を実現する手段の一つであり、性質そのものではない。結果が分からないままなら停止しうる。restart や reconnect 成功だけで未終結を返却済みにしない。

この境界は provider 内の処理や副作用の停止、取消の実効性、返却期限を仮定しない。実物の履歴の完全性・相関・保存、実装の適合、再開や配送の進行も保証しない。既存の budget / ack 等を廃止せず、通常 batch の復旧に新たな continue 操作を要求しない。
