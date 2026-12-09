/-! # attempt ID の純粋候補

旧単調採番の算法だけを独立させる。呼出し側の使用・共有 owner・restart を越えた
freshness や ID 再使用の拒否を保証しない。
-/
namespace ConductorTransitionContract.AttemptAllocator

def allocate (next : Nat) : Nat × Nat := (next, next + 1)

theorem allocate_next (next : Nat) : (allocate next).2 = (allocate next).1 + 1 := rfl

theorem allocate_fresh_below (next id : Nat) (h : id < next) : id ≠ (allocate next).1 := by
  intro eq
  subst id
  exact Nat.lt_irrefl next h

end ConductorTransitionContract.AttemptAllocator
