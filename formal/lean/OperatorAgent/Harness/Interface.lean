/-! # 共通ハーネスの外形（骨組み）

operator と assistant は同じ外形の別 instance を持ち、役割別接続が入出力と
手段をつなぐ。Agent は tool ループを所有し、tool 効果と試行の相関は接続側の
材料である。ここに旧 tool 仲介や Ensemble Core の配線を import しない。

message は受付単位、batch は一回の send の payload、予定操作は発行条件・依存と
発行前の取り下げを持つ意図、観測履歴は発行・返却・判明を対象と関係づける。
受付順と発行順は別。未終結 send に対する制御操作を扱いながら、同一会話への send
を重ねない。操作時に対象会話・send と押し出す message を固定し、古い interrupt
を新しい send に適用しない。view 読取と受付の競合の解決方式は未決。

3状態と未終結を分ける。結果 unknown として返却された send は終結し、直前操作結果は
failed として新規 send を止める。返却有無自体が不明なら未終結のまま。cancel 返却は
send の終結ではない。次の send は終結のほか3状態・先行記録等の条件を要する。
引渡しや記録の報告には対象に対応した根拠が必要である。

以下は区別のための型の置き場であり、フィールド・遷移・性質の命題を定めない。
特に対象参照の寿命・依存の表現・batch 選択・自動 interrupt・永続化は未決。 -/
namespace OperatorAgent.Harness

/-- 一つの共通ハーネスの外形。構造の型はすべて未形式化の置き場。 -/
structure Interface where
  /-- 会話への参照。resume をまたぐ同一性は未決。 -/
  ConversationRef : Type
  /-- 対象 send への参照。 -/
  SendRef : Type
  /-- 待機 message の参照。send への参照とは別。 -/
  MessageRef : Type
  /-- 発行された操作を識別する参照。 -/
  OperationRef : Type
  /-- 属性付き入力の置き場。属性の内容は未決。 -/
  Message : Type
  /-- 一回の send の payload の置き場。構築時点は未決。 -/
  Batch : Type
  /-- 予定操作の条件・対象・依存の置き場。 -/
  PlannedOperation : Type
  /-- 発行・返却・判明等の観測の置き場。 -/
  Observation : Type
  /-- 観測を対象・操作に関係づける履歴の置き場。永続 journal ではない。 -/
  ObservationHistory : Type
  /-- 会話・現在の対象・待機入力と可否／未判明を示す公開 view の置き場。 -/
  TargetView : Type
  /-- 会話・send・message の対象を操作時に固定する受付の置き場。 -/
  OperationIntent : Type
  /-- 対象を固定できたか・古いか・未判明かを扱う結果の置き場。 -/
  CaptureResult : Type
  /-- 外部 Agent/runtime に発行する要求の置き場。 -/
  Request : Type
  /-- 対象・根拠を持つ接続側への報告の置き場。 -/
  Report : Type
  /-- runtime・保存等の必要な外部仮定。具体的な命題は未形式化。 -/
  assumptions : Prop
  /-- 上記の条件を含む保証の置き場。具体的な命題は未形式化。 -/
  guarantees : Prop

end OperatorAgent.Harness
