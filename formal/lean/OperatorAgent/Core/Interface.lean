/-! # operator-agent 本体の外形（骨組み）

二つの独立した会話と共有スレッドを用いて協働する本体の置き場。
人は operator と対話し、人以外の入力は基本的に assistant が受け、
conductor への依頼・返答の手段も assistant 側にある。
意思決定者の選択や応答は保証せず、各手段の提供と実際の判断を区別する。
具体的な操作・状態・役割の配線と実行層の接続は未形式化。 -/
namespace OperatorAgent.Core

/-- 本体の独立した仮定と保証の置き場。 -/
structure Interface where
  /-- runtime・保存・外部接続先に必要な条件。 -/
  assumptions : Prop
  /-- 対話・再開・失敗の識別など本体に期待する約束。 -/
  guarantees : Prop

end OperatorAgent.Core
