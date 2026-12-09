import Lean
import core.src.conductor.«transition-core».Contract

/-! 有限の混合 trace。TS 側の同じ入力と射影は trace-replay.test.ts が比較する。 -/
open Lean ConductorTransitionContract

namespace ComposedInboxExample

def allowed (_ : Json) : Prop := True

def p (value : Json) : BoundaryPayload Json allowed := ⟨value, True.intro⟩

def initial : ConductorState Json allowed :=
  { lease := none, agentAvailable := true, attentionAttempt := none }

def restored := stepConductor initial
  (.inboxRestore [⟨{ id := 1, payload := p (toJson "payload") }, false⟩]
    [(⟨2, [1], 2, .unknown, true⟩, some (p (Json.mkObj [("message", toJson "resume")]))) ] [] false)
def started := stepConductor restored.state (.inboxEvent (.start 2 3 .recovery) false none none)
def invoked := stepConductor started.state (.inboxEvent (.invoked 3) false none none)
def unknown := stepConductor invoked.state (.inboxEvent (.result 3 .unknown) true none none)
def blocked := stepConductor unknown.state (.sendRequested 4 (p (toJson "payload")))

def notice (t : ConductorTransition Json allowed) : Json :=
  match t.inboxPayloadActions with
  | [.startInboxBatchSend _ _ (some payload)] => payload.value
  | _ => Json.null

def snapshot (t : ConductorTransition Json allowed) : Json :=
  Json.mkObj [
    ("lease", toJson t.state.lease.isSome),
    ("started", toJson t.state.started.isSome),
    ("attention", toJson t.state.attentionAttempt.isSome),
    ("blocked", toJson t.state.inboxBlocked),
    ("hold", toJson t.state.hold.enabled),
    ("units", toJson (t.state.inbox.batches.map (·.units))),
    ("notice", notice t),
    ("normalStart", toJson (!t.actions.isEmpty))]

#eval IO.println ((toJson ([restored, started, invoked, unknown, blocked].map snapshot)).compress)

end ComposedInboxExample
