import «core».src.permission.Contract

/-! #1333 の最初の13入力。TS とは別に実行する。TS 出力は期待値として使わない。 -/
namespace PermissionPolicyContractChecks
open PermissionPolicyContract

/-- [仮置き] 比較前に固定した有限入力。文字列は前処理せず両側へ渡す。
metadata-variant は同じ toolName の TS request 射影の限定確認に対応する。 -/
def cases : List (String × Input) := [
  ("default-read", ⟨"Read", {}⟩),
  ("default-shell", ⟨"Shell", {}⟩),
  ("deny-shell", ⟨"Shell", { denyTools := some ["Shell"] }⟩),
  ("allow-shell", ⟨"Shell", { allowTools := some ["Shell"] }⟩),
  ("unlisted-shell", ⟨"Shell", { allowTools := some ["Read"] }⟩),
  ("disable-read", ⟨"Read", { allowReadOnlyTools := some false }⟩),
  ("empty-allow", ⟨"Read", { allowTools := some [] }⟩),
  ("case-insensitive", ⟨"ShElL", { allowTools := some ["sHeLl"] }⟩),
  ("spaced-tool", ⟨" Read ", {}⟩),
  ("spaced-list-entry", ⟨"Shell", { allowTools := some [" Shell "] }⟩),
  ("overlap", ⟨"Shell", { allowTools := some ["Shell"], denyTools := some ["Shell"] }⟩),
  ("explicit-read-with-disabled-default", ⟨"Read", {
    allowTools := some ["Read"], allowReadOnlyTools := some false }⟩),
  ("metadata-variant", ⟨"Read", {}⟩)]

/-- [仮置き・検査の表示] 設計の各約束へ具体関係を渡し、前提と保証を個別に返す。
前提 false は充足を示す例と数えない。前提を結果から選ばない。 -/
def obligations (input : Input) (result : Verdict) : List (String × Bool × Bool) := [
  ("deny", denyPremise trialMatches input, denyGuarantee result),
  ("allow", allowPremise trialMatches input, allowGuarantee result),
  ("unlisted", unlistedPremise trialMatches input, askGuarantee result),
  ("default-read", defaultReadPremise trialReadOnly input, allowGuarantee result),
  ("disabled-read", disabledReadPremise trialReadOnly input, disabledReadGuarantee result)]

/-- [仮置き・検査の表示] 前提が真になった約束だけを保証の成否と対に表示する。
前提は固定関係と入力だけから計算し、失敗する保証も表示から落とさない。 -/
def activeObligations (input : Input) (result : Verdict) : List (String × Bool) :=
  (obligations input result).filterMap fun (name, premise, guarantee) =>
    if premise then some (name, guarantee) else none

#eval cases.map fun (id, input) => (id, trialEvaluate input,
  activeObligations input (trialEvaluate input))

-- 仮置き内の guard。実装の期待値でも一般的な充足証明でもない。
#guard trialEvaluate ⟨"Read", {}⟩ == .allow
#guard trialEvaluate ⟨"Read", { allowTools := some [] }⟩ == .ask
#guard trialEvaluate ⟨"Shell", { denyTools := some ["Shell"] }⟩ == .deny
#guard trialMatches "ShElL" "sHeLl"
#guard !trialMatches " Read " "Read"

-- 実装の三値を一つに潰さない、局所的な比較器感度の確認。
#guard Verdict.allow != Verdict.deny
#guard Verdict.allow != Verdict.ask
#guard Verdict.deny != Verdict.ask

-- 同じ入力で deny / allow の両前提が真になることと、各保証の独立評価。
#guard denyPremise trialMatches ⟨"Shell", { denyTools := some ["Shell"], allowTools := some ["Shell"] }⟩
#guard allowPremise trialMatches ⟨"Shell", { denyTools := some ["Shell"], allowTools := some ["Shell"] }⟩
#guard denyGuarantee .deny
#guard !allowGuarantee .deny
#guard !denyGuarantee .allow
#guard allowGuarantee .allow

/-- [観測] 追加 TS 検査の初回実行で得た case ID と三値。
TS の結果を計算モデルの期待値や具体関係の選択には使わず、固定済みの
条件つき約束へ観測値を渡すためだけに記録する。実行コマンドと元入力は Issue #1333。
TS の rules 省略 (表示上 null) は Lean の空 Rules に対応する。 -/
def observedTS : List (String × Verdict) := [
  ("default-read", .allow), ("default-shell", .ask), ("deny-shell", .deny),
  ("allow-shell", .allow), ("unlisted-shell", .ask), ("disable-read", .ask),
  ("empty-allow", .ask), ("case-insensitive", .allow), ("spaced-tool", .allow),
  ("spaced-list-entry", .allow), ("overlap", .deny),
  ("explicit-read-with-disabled-default", .allow), ("metadata-variant", .allow)]

-- 観測の並記で入力対応を取り違えず、zip で末尾を落とさないための局所確認。
#guard cases.length == observedTS.length
#guard cases.map Prod.fst == observedTS.map Prod.fst
#eval (cases.zip observedTS).map fun ((id, input), (_, result)) =>
  (id, result, activeObligations input result)

-- 初回差と約束の不充足を消さず、同じ具体関係で再表示可能に保持する。
#guard trialEvaluate ⟨" Read ", {}⟩ != Verdict.allow
#guard trialEvaluate ⟨"Shell", { allowTools := some [" Shell "] }⟩ != Verdict.allow
#guard unlistedPremise trialMatches ⟨"Shell", { allowTools := some [" Shell "] }⟩
#guard !askGuarantee .allow

end PermissionPolicyContractChecks
