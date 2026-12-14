import Ensemble.Flow.ThreadDialogueExamples
import Ensemble.Flow.ThreadDialogueAgentExamples

/-! # 対話の例と局所性質の公理確認 -/

#print axioms Ensemble.Flow.ThreadDialogue.Agents.Examples.contextIsolation
#print axioms Ensemble.Flow.ThreadDialogue.Agents.Examples.independentContextsWitness
#print axioms Ensemble.Flow.ThreadDialogue.Examples.roles
#print axioms Ensemble.Flow.ThreadDialogue.Examples.autoSelectionExcludesArchived
#print axioms Ensemble.Flow.ThreadDialogue.Examples.autoRouteRequiresSelection
#print axioms Ensemble.Flow.ThreadDialogue.Examples.selectionFacts
#print axioms Ensemble.Flow.ThreadDialogue.Examples.selectionArchiveRaceWitness
#print axioms Ensemble.Flow.ThreadDialogue.Examples.generalDecisionTargetsGeneral
#print axioms Ensemble.Flow.ThreadDialogue.Examples.generalArchiveForbidden
#print axioms Ensemble.Flow.ThreadDialogue.Examples.initialHasGeneral
#print axioms Ensemble.Flow.ThreadDialogue.Examples.generalHeadIsPermanent
#print axioms Ensemble.Flow.ThreadDialogue.Examples.generalHeadPreserved
#print axioms Ensemble.Flow.ThreadDialogue.Examples.generalAcrossRun
#print axioms Ensemble.Flow.ThreadDialogue.Examples.anyInitialGeneralAcrossRun
#print axioms Ensemble.Flow.ThreadDialogue.Examples.initialGeneralAcrossRun
#print axioms Ensemble.Flow.ThreadDialogue.Examples.noGeneralArchive
#print axioms Ensemble.Flow.ThreadDialogue.Examples.generalArchiveRejected
#print axioms Ensemble.Flow.ThreadDialogue.Examples.firstGeneralWitness
#print axioms Ensemble.Flow.ThreadDialogue.Examples.generalWriteFailureWitness
#print axioms Ensemble.Flow.ThreadDialogue.Examples.noticeNeedsPush
#print axioms Ensemble.Flow.ThreadDialogue.Examples.operatorEntryNeedsNotice
#print axioms Ensemble.Flow.ThreadDialogue.Examples.operatorMessageWitness
#print axioms Ensemble.Flow.ThreadDialogue.Examples.distinctOriginsWitness
#print axioms Ensemble.Flow.ThreadDialogue.Examples.focusedClassificationWitness
#print axioms Ensemble.Flow.ThreadDialogue.Examples.unknownNeedsAttempt
#print axioms Ensemble.Flow.ThreadDialogue.Examples.unknownRecordNeedsOrigin
#print axioms Ensemble.Flow.ThreadDialogue.Examples.sendRequiresOrigin
#print axioms Ensemble.Flow.ThreadDialogue.Examples.successNeedsAttempt
#print axioms Ensemble.Flow.ThreadDialogue.Examples.retryNeedsUnknownRecord
#print axioms Ensemble.Flow.ThreadDialogue.Examples.unknownBlocksSend
#print axioms Ensemble.Flow.ThreadDialogue.Examples.unknownDoesNotSettle
#print axioms Ensemble.Flow.ThreadDialogue.Examples.unknownUntilDecision
#print axioms Ensemble.Flow.ThreadDialogue.Examples.unknownAcrossRun
#print axioms Ensemble.Flow.ThreadDialogue.Examples.noSendWithoutDecision
#print axioms Ensemble.Flow.ThreadDialogue.Examples.archivedRejects
#print axioms Ensemble.Flow.ThreadDialogue.Examples.restartPreserves
#print axioms Ensemble.Flow.ThreadDialogue.Examples.archiveHidden
#print axioms Ensemble.Flow.ThreadDialogue.Examples.appendOnly
#print axioms Ensemble.Flow.ThreadDialogue.Examples.dialogueWitness
#print axioms Ensemble.Flow.ThreadDialogue.Examples.splitFacts
#print axioms Ensemble.Flow.ThreadDialogue.Examples.groupedFacts
#print axioms Ensemble.Flow.ThreadDialogue.Examples.pullAndSendFacts
#print axioms Ensemble.Flow.ThreadDialogue.Examples.unknownFacts
#print axioms Ensemble.Flow.ThreadDialogue.Examples.staleUnknownRecordRejected
#print axioms Ensemble.Flow.ThreadDialogue.Examples.unknownRestartWitness
#print axioms Ensemble.Flow.ThreadDialogue.Examples.positionMayLag
#print axioms Ensemble.Flow.ThreadDialogue.Examples.archiveFacts
#print axioms Ensemble.Flow.ThreadDialogue.Examples.restartFacts
#print axioms Ensemble.Flow.ThreadDialogue.Examples.generalToOtherRejected
#print axioms Ensemble.Flow.ThreadDialogue.Examples.unreceivedOriginRejected
#print axioms Ensemble.Flow.ThreadDialogue.Examples.forbiddenRoles
