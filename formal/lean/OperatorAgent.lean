import OperatorAgent.Wiring
import OperatorAgent.ShutdownResume.Checks
import OperatorAgent.Harness.Example
import OperatorAgent.Harness.MachineExample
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
停止・再開 slice には限定した子からの詳細化がある。集約自体は骨組み全体への
接続ではなく、実装適合は未接続。 -/
