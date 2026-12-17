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

| 入口 | コア操作との対応 |
|---|---|
| `issue`・`run` | 場を作る、または保存された場を再開する |
| `session` | 場の記録を読む。読取は場を動かさない |
| 場の制御口 | 場に介入する・場を観測する・外から場を止める |
| `notes`・`secret` | 材料を出し入れする。コア操作への直接の配線はない |
| 環境サブコマンド | 設定・資格情報などを用意する。コア操作への直接の配線はない |
| secret の受け渡し口 | 材料側で値を受け渡す。コアの操作ではない |

介入には TTY などの経路もあり、その詳細は後続。これは対応の説明であって、個々の
通信 API と操作の詳細な対応や、停止経路を制御口だけに限る規則ではない。

Commands と Communication のファイルは入口の仮置き場であり、群単位の契約階層を
確定するものではない。secret 口を材料サブコマンドの子とも決めない。外部モジュールは
子ではなく、必要な仮定の相手である。operator-agent とユースケースは木の外にある。

親から子への配線の詳細、親の外形への詳細化、各子の下側はいずれも未接続である。
このファイルの import は構造の置き場を示すもので、詳細化や実装適合の証明ではない。 -/
