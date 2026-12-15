import «operator-agent».src.«thread-storage».RunningRead

/-! # 受付順の同期操作

四種の操作と保存完了／失敗の外部観測を受付順の有限列として与える。各要素を同期 step で
処理し、失敗・拒否も結果に含めて次へ進む。実受付との対応や実装キューは定めない。
-/
namespace ThreadStorageContract.OrderedWrites

open RunningRead

/-- 値は受付順と同期保存の観測であり、ID・retry や実キューではない。 -/
abbrev Request := Operation × Bool

/-- 唯一の状態を順に更新し、入力ごとに一件の結果を同じ順序で返す。 -/
def run (s : View) : List Request → View × List Result
  | [] => (s, [])
  | (op, persisted) :: rest =>
      let first := write s op persisted
      let later := run first.1 rest
      (later.1, first.2 :: later.2)

/-- 先頭の結果が成功・失敗・拒否のどれでも、残りを同じ step で処理する。 -/
theorem runCons (s : View) (op : Operation) (persisted : Bool) (rest : List Request) :
    run s ((op, persisted) :: rest) =
      ((run (write s op persisted).1 rest).1,
       (write s op persisted).2 :: (run (write s op persisted).1 rest).2) := by
  rfl

/-- 受付の各要素に順番通り一つの結果がある。 -/
theorem resultCount (s : View) (requests : List Request) :
    (run s requests).2.length = requests.length := by
  induction requests generalizing s with
  | nil => rfl
  | cons request rest ih =>
    cases request with
    | mk op persisted => simp [run, ih]

/-- 任意の prefix を先に処理してから suffix を処理することと同じ。 -/
theorem runAppend (s : View) (a b : List Request) :
    run s (a ++ b) =
      ((run (run s a).1 b).1, (run s a).2 ++ (run (run s a).1 b).2) := by
  induction a generalizing s with
  | nil => simp [run]
  | cons request rest ih =>
    cases request with
    | mk op persisted => simp [run, ih]

#print axioms runCons
#print axioms resultCount
#print axioms runAppend

end ThreadStorageContract.OrderedWrites
