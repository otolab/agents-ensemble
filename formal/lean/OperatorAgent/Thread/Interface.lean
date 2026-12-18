/-! # 二者の共有スレッド（骨組み）

operator と assistant は各自の会話とは別の共有媒体で協働する。
投稿、読取、通知、保存、再開の細部と外部保存への接続は未形式化。
書込みと通知、保存成功と Agent への引渡しを同一視しない。 -/
namespace OperatorAgent.Thread

/-- 共有媒体の仮定と保証の置き場。 -/
structure Interface where
  /-- 保存など周囲に求める条件。 -/
  assumptions : Prop
  /-- 媒体から観測できる約束。具体的な命題は未形式化。 -/
  guarantees : Prop

end OperatorAgent.Thread
