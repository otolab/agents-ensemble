import Ensemble.Flow.Properties
import Ensemble.Flow.Legacy.Batch.ReplayProof
import Ensemble.Flow.Legacy.Batch.Examples

/-! # 旧 batch recovery の互換入口

旧 relation・射影・証明・例を集約する。unknown-only の旧 source 条件は ADR 0098 / 0099 の
reconnect・interrupt を含まない。新経路と旧 view の trace 接続は未証明。
-/
