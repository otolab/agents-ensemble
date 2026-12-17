import Ensemble.Interface
import Ensemble.Commands.Place
import Ensemble.Commands.Records
import Ensemble.Commands.Materials
import Ensemble.Commands.Environment
import Ensemble.Communication.Control
import Ensemble.Communication.Secret
import Ensemble.Core.Interface
import External.DecisionMaker
import External.Runtime
import External.TargetAndEnvironment
import External.Storage

/-! # Ensemble の下側の構造（骨組み）

独立した親の外形の下側に、サブコマンドと通信の入口外形群、コア、その配線を置く。
入口とコア操作との対応を、構造の置き場として次のように示す。

| 入口 | 使うコア操作 | コア以外の対応・注記 |
|---|---|---|
| `issue`・`run` | 作る・再開する | 人が席に座る |
| `session` | 記録を読む | 読取は場を動かさない |
| `notes`・`secret` | なし | 場の外の材料を出し入れする。コアから独立している |
| 環境サブコマンド | なし | 設定・資格情報などを用意する。コアを参照しない |
| 場の制御口 | 介入する・観測する・止める | 外から場を監督する通信入口 |
| secret の受け渡し口 | なし | 材料側で値を受け渡す通信入口 |

介入には TTY などの経路もあり、その詳細は後続。これは対応の説明であって、個々の
通信 API と操作の詳細な対応や、停止経路を制御口だけに限る規則ではない。保存記録の
外部直接読取を入口に数えるかは未決であり、表には含めない。

Commands と Communication のファイルは入口の仮置き場であり、群単位の契約階層を
確定するものではない。secret 口を材料サブコマンドの子とも決めない。外部モジュールは
子ではなく、必要な仮定の相手である。operator-agent とユースケースは木の外にある。

親から子への配線の詳細、親の外形への詳細化、各子の下側はいずれも未接続である。
このファイルの import は構造の置き場を示すもので、詳細化や実装適合の証明ではない。 -/
