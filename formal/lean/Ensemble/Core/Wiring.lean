import Ensemble.Core.Interface
import Ensemble.Core.Seat
import Ensemble.Core.Record
import Ensemble.Core.Wiring.InputDelivery
import External.DecisionMaker
import External.Runtime
import External.TargetAndEnvironment
import External.Storage

/-! # コアの下側：席・場の記録・配線

独立したコアの外形の下側に、席と場の記録を置く。配線は席間の依頼、問いと回答の
対応、席と記録の受渡しを扱う。問い・許可はこの段で別の子にしない。親の外形は
子の組から定義せず、下の表は操作と責務の対応を文章で示すものである。

| 操作 | 席 | 場の記録 | 親の配線 |
|---|---|---|---|
| 作る | 席を用意する | 記録を始める | 対象・席・記録を結ぶ。できかけを稼働中と言わない |
| 再開する | 続きとして席を用意する | 再開材料を渡す | 引き継げなかったものを明らかにする |
| 介入する | 必要な席が入力を受ける | 起きた事実を扱う | 受付・失敗と問い／回答の対応を扱い、席に渡す |
| 観測する | 必要な情報を出す | 必要な情報を出す | 場の状態と未回答の問いを観測できた範囲で返す |
| 記録を読む | 席を動かさない | 履歴を渡す | 読取を結び、場を変えない |
| 止める | 活動を止める | 再開材料を残す | 場の停止を扱う |

対象・設定等の作成時の利用可能性、runtime の send・成功ターンの記録・resume、
保存の可読性と原子性は ADR 0102 の External にある仮定であり、意思決定者の
選択・応答には仮定を置かない。外部の監督による watch は Ensemble の外にある。
コアは観測・介入を提供し、席間の依頼はこの配線に置く。各配送・hold・selection
の所属は一括で決めない。

表は遷移順序や失敗処理、停止越しの要求・権限・回答先の有効性を定めない。
入力配送の属性を中心にした初稿は `Wiring/InputDelivery.lean` に置く。
import は構造の参照であり、詳細化・置き換え・実装適合の証明ではない。 -/
