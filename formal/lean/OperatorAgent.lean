import OperatorAgent.Wiring
import OperatorAgent.Harness.Example
import OperatorAgent.Harness.MachineExample
import OperatorAgent.AgentModule.Example
import OperatorAgent.Thread.ThreadDialogue
import OperatorAgent.Thread.Storage
import OperatorAgent.Thread.StorageChecks
import OperatorAgent.ThreadDialogue.Examples
import OperatorAgent.ThreadDialogue.ReadChecks
import OperatorAgent.ThreadDialogue.Sync
import OperatorAgent.ThreadDialogue.AgentsExamples
import OperatorAgent.AssistantIO.Example
import OperatorAgent.AssistantIngest.Example

/-! operator-agent 最上部の独立した mock 骨組みと既存モデルの集約入口。
集約は本体への接続ではなく、詳細契約・実装適合は未接続。 -/
