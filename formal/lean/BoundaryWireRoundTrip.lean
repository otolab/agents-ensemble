import «core».src.conductor.«transition-core».formal.Wire

/-! Test helper: one wire JSON value on stdin, the validated wire on stdout. -/

def main : IO UInt32 := do
  let input ← IO.getStdin
  let output ← IO.getStdout
  let errorOutput ← IO.getStderr
  let line ← input.getLine
  match Lean.Json.parse line >>= ConductorTransitionContract.Wire.fromJson with
  | .error message =>
      errorOutput.putStrLn message
      return 1
  | .ok table =>
      output.putStrLn (ConductorTransitionContract.Wire.toJson table).compress
      return 0
