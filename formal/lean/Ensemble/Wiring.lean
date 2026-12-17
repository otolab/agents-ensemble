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
場を作る・再開する入口と記録を読む入口はコアを使う。場の制御口からは、介入・観測・
外からの停止をコアの操作へ配線する。介入には TTY などの経路もあり、その詳細は後続。
secret の受け渡し口は材料側であり、コアの操作ではない。材料と環境のサブコマンドから
コアへの直接の配線はない。

Commands と Communication のファイルは入口の仮置き場であり、群単位の契約階層を
確定するものではない。secret 口を材料サブコマンドの子とも決めない。外部モジュールは
子ではなく、必要な仮定の相手である。operator-agent とユースケースは木の外にある。

親から子への配線の詳細、親の外形への詳細化、各子の下側はいずれも未接続である。
このファイルの import は構造の置き場を示すもので、詳細化や実装適合の証明ではない。 -/
