/-! # 人の入口（骨組み）

起動・TTY を通じた対話、停止・再開、Esc と queue 待ち入力の押し出しを扱う。
通常入力は interrupt なし・最優先化。Esc と送信を伴う押し出しは区別する。
失敗した会話への新規ターンを止め、当該 Agent に頼らず人へ失敗を知らせる。
新しい会話への切替は人が決め、黙って自動切替しない。
具体的な UI・操作型・通信入口・通知不能時の扱いは未形式化。 -/
namespace OperatorAgent.Entry.Human

/-- 人の入口の仮定と保証の置き場。 -/
structure Interface where
  /-- 必要な外部条件。人の選択・応答は含めない。 -/
  assumptions : Prop
  /-- 入口から見える約束。内容と本体との接続は未形式化。 -/
  guarantees : Prop

end OperatorAgent.Entry.Human
