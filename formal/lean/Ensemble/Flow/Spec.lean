import Ensemble.Flow.Properties
import Ensemble.Flow.Legacy.Spec

/-! # 旧 Flow 仕様の互換入口

旧 view の基盤・維持する性質と旧 replay / 観測条件を集約する。旧条件を ADR 0098 / 0099 の
新経路に課さない。新しい将来契約は `Flow/DispatchRecovery.lean` にあり、両 view の接続は未証明。
-/
