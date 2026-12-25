import OperatorAgent.Interface
import OperatorAgent.Entry.Human
import OperatorAgent.Core.Interface
import OperatorAgent.Core.Wiring
import OperatorAgent.ShutdownResume.Wiring

/-! # operator-agent 最上部の下側（骨組み）

人の入口と独立した本体、その配線の置き場。起動・TTY の操作と本体への対応、
通信入口の有無と親全体の詳細化は未記述。`ShutdownResume.Wiring` は停止・再開
slice の子の全対象一段を独立外形へ写すが、この骨組み全体との形式的接続や
実装の一致は示さない。import 自体は証明ではない。 -/
