import OperatorAgent.Wiring
import OperatorAgent.Harness.Example
import OperatorAgent.Harness.MachineExample
import OperatorAgent.AgentModule.Example
import OperatorAgent.AgentModule.RuntimeExample
import OperatorAgent.AgentModule.PresentationExample
import OperatorAgent.AgentModule.FormationExample
import OperatorAgent.AgentModule.ResumptionExample
import OperatorAgent.AgentModule.Reception
import OperatorAgent.AgentModule.Usage
import OperatorAgent.AgentModule.Tools
import OperatorAgent.AgentModule.PeerTools
import OperatorAgent.AgentModule.PeerExample
import OperatorAgent.Core.Example
import OperatorAgent.Thread.ThreadDialogue
import OperatorAgent.Thread.Storage
import OperatorAgent.Thread.StorageChecks
import OperatorAgent.ThreadDialogue.Examples
import OperatorAgent.ThreadDialogue.ReadChecks
import OperatorAgent.ThreadDialogue.Sync
import OperatorAgent.ThreadDialogue.AgentsExamples
import OperatorAgent.AssistantIO.Example
import OperatorAgent.AssistantIngest.Example

/-! operator-agentの骨組み、Moduleの局所外形・意味的成立/維持・実行接続・会話提示、
二会話・Threadの稼働中対象配線、および既存モデルの集約入口。
集約自体は接続証明ではない。各対象部分の保証と未接続はREADMEに記す。 -/
