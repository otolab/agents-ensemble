import core.formal.ConductorTrace.ComposedInboxExample

open Lean

namespace Bridges.Oracle.ComposedInboxExample

#eval IO.println ((toJson ([restored, started, invoked, unknown, blocked].map snapshot)).compress)

end Bridges.Oracle.ComposedInboxExample
