import OperatorAgent.Interface
import OperatorAgent.Entry.Human
import OperatorAgent.Core.Interface
import OperatorAgent.Core.Wiring

/-! # operator-agent 最上部の下側（骨組み）

人の入口と独立した本体、その配線の置き場。起動・TTY の操作と本体への対応、
通信入口の有無、外部相手への接続、親の保証の詳細化は未記述。
import は構造の参照であり、証明・実装の一致を意味しない。 -/
