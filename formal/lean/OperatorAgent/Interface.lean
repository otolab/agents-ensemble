/-! # operator-agent の最上部の外形（骨組み）

人の入口と本体を持つ独立したシステムの、外から見た約束の置き場。
人の対話、起動・停止・再開と失敗の通知を扱う。外部プログラムが接続する
入口の有無は未確定であり、新しい通信入口を仮定しない。watch・Ensemble への
外向き接続は入口と混同しない。人や LLM の選択・応答に仮定を置かない。
入口・本体の組からこの外形を定義せず、詳細化もまだ証明しない。 -/
namespace OperatorAgent.Top

/-- システム全体の仮定・保証の置き場。命題の内容は未形式化。 -/
structure Interface where
  /-- runtime・保存などへの仮定。意思決定者への仮定は含めない。 -/
  assumptions : Prop
  /-- 入口から利用者に見える約束。各操作の文面は未形式化。 -/
  guarantees : Prop

end OperatorAgent.Top
