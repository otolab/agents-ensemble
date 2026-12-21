/-!
# permission の policy 判定スライス（#1333）

[仮置き・境界] `packages/core/src/permission/index.ts` の公開
`evaluatePermissionPolicy(request, rules?)` だけに対応する。承認と最初の仮置き:
https://github.com/otolab/agents-ensemble/issues/1333#issuecomment-7903864909
https://github.com/otolab/agents-ensemble/issues/1333#issuecomment-7903885312
初回結果・記述補正の履歴・未裁定の問い・方法評価:
https://github.com/otolab/agents-ensemble/issues/1333#issuecomment-7904013827

通常の request / rules を対象とし、toolName への射影は仮置きである。
省略した rules は空の Rules、allowTools の省略と明示的な空配列は区別する。
未記述: params の parse、名前推論、optionId、pipeline/broker/pending、conductor、
Pi authorizer/gate、sandbox、実操作、getter/proxy・疎配列・不正型の JS 値、
Unicode 全域・locale の一般的な同値性。permission 全体の保証ではない。

実装は読むが変更しない。具体計算は設計の確定ではない。
設計の条件つき約束は出力と独立した関係を受け取る。deny 優先などの除外条件を
description に書かれていない約束へ追加せず、前提の重なりを検査側へ返す。
実装由来の各仮置きは以下の docstring に元ファイル・関数・定数を記す。
-/
namespace PermissionPolicyContract

/-- [設計] 三値の判定。docs/adr/0007-permission-pipeline.md の段1と ask、
permission-policy.test.ts の describe `evaluatePermissionPolicy` の5項目が出典。 -/
inductive Verdict where
  | allow | deny | ask
  deriving BEq, Repr

/-- [仮置き・入出力表現] policy の指定欄。元: permission-policy.ts / PermissionPolicyRules。
interface の型を Lean に表し、省略と空リストを区別する。各欄の意味の設計出典は
interface docstring と同名テスト。型の表現そのものは仮置きとする。 -/
structure Rules where
  allowTools : Option (List String) := none
  denyTools : Option (List String) := none
  allowReadOnlyTools : Option Bool := none
  deriving Repr

/-- [仮置き・境界の射影] request を toolName に射影し、rules 省略を空にする。
元: permission-policy.ts / evaluatePermissionPolicy（toolName のみ参照）。
metadata の影響なしは設計根拠ではなく、追加 TS の通常 request 例で限定確認する。 -/
structure Input where
  toolName : String
  rules : Rules := {}
  deriving Repr

/-- [仮置き] ASCII の大小文字だけ同一視し、前後空白は保持する。
case-insensitive / exact の出典は PermissionPolicyRules の docstring。
元: packages/core/src/permission/permission-policy.ts / normalizeToolName は
trim/toLowerCase。読んだが trim は採らず、ASCII に限定した最小の具体化とする。
空白の扱いの差と文字域の未記述を問いにできるようにする。 -/
def trialNormalize (name : String) : String :=
  String.ofList (name.toList.map fun c =>
    if 'A' ≤ c && c ≤ 'Z' then Char.ofNat (c.toNat + 32) else c)

/-- [仮置き] 出力と独立した具体的一致関係。
元: permission-policy.ts / matchesList の要素比較を読み、上記の正規化だけで具体化。
空白を除く実装の同一視を設計の根拠にはしない。 -/
def trialMatches (name entry : String) : Bool :=
  trialNormalize name == trialNormalize entry

/-- [仮置き] 省略したリストには所属しない。
元: permission-policy.ts / matchesList。通常の配列だけを List として扱う。 -/
def trialMember (rel : String → String → Bool) (name : String)
    (entries : Option (List String)) : Bool :=
  entries.any (fun xs => xs.any (rel name))

/-- [仮置き] read-only の具体語彙6語。
元: packages/core/src/permission/permission-policy.ts / DEFAULT_READ_ONLY_TOOLS。
docs/architecture.md の read-only allowlist は具体語彙を定めていない。
そのため語彙と上記正規化の組は仮置きであり、設計とはしない。 -/
def trialReadOnly (name : String) : Bool :=
  ["read", "grep", "glob", "semanticsearch", "listmcpresources", "fetchmcpresource"].any
    (trialMatches name)

/-- [仮置き] 最初の具体計算。元: permission-policy.ts / evaluatePermissionPolicy。
deny 優先と残余 ask は読んだ実装から採った。allowTools 明示（空でも）時には
read-only 設定を無視することは Rules の docstring が出典だが、混在した計算全体は
仮置きとする。比較後に一致へ合わせて変えない。 -/
def trialEvaluate (input : Input) : Verdict :=
  if trialMember trialMatches input.toolName input.rules.denyTools then .deny
  else match input.rules.allowTools with
    | some xs => if xs.any (trialMatches input.toolName) then .allow else .ask
    | none => if input.rules.allowReadOnlyTools != some false && trialReadOnly input.toolName
      then .allow else .ask

/-- [設計] `denies denylisted tools` (permission-policy.test.ts:9)。
具体的一致関係を受け取る前提。重複 allowlist の除外は加えない。 -/
def denyPremise (rel : String → String → Bool) (input : Input) : Bool :=
  input.rules.denyTools.any (fun xs => xs.any (rel input.toolName))

/-- [設計] deny 所属なら deny。同じ description が出典。 -/
def denyGuarantee (result : Verdict) : Bool := result == .deny

/-- [設計] `allows allowlisted tools` (permission-policy.test.ts:15)。
deny に非所属という前提は元の文にないので加えない。 -/
def allowPremise (rel : String → String → Bool) (input : Input) : Bool :=
  input.rules.allowTools.any (fun xs => xs.any (rel input.toolName))

/-- [設計] allow 所属なら allow。同じ description が出典。 -/
def allowGuarantee (result : Verdict) : Bool := result == .allow

/-- [設計] `asks for non-allowlisted tools when allowTools is set`
(permission-policy.test.ts:21)。明示された空リストも設定済み。
deny 除外を加えず、具体関係の下で非所属を前提とする。 -/
def unlistedPremise (rel : String → String → Bool) (input : Input) : Bool :=
  input.rules.allowTools.isSome &&
    !input.rules.allowTools.any (fun xs => xs.any (rel input.toolName))

/-- [設計] 設定済み allowlist に非所属なら ask。同じ description が出典。 -/
def askGuarantee (result : Verdict) : Bool := result == .ask

/-- [設計] `auto-allows read-only tools by default` (permission-policy.test.ts:27)
と Rules docstring の allowTools 省略時、false で無効という条件。
read-only の内容は具体関係として受け取り、deny 除外は補わない。 -/
def defaultReadPremise (readOnly : String → Bool) (input : Input) : Bool :=
  input.rules.allowTools.isNone && input.rules.allowReadOnlyTools != some false &&
    readOnly input.toolName

/-- [設計] `can disable read-only auto-allow` (permission-policy.test.ts:32)
の read-only 入力で無効化した場合。allowTools 明示時は無視する Rules docstring により
省略時だけを前提とし、deny 除外は加えない。 -/
def disabledReadPremise (readOnly : String → Bool) (input : Input) : Bool :=
  input.rules.allowTools.isNone && input.rules.allowReadOnlyTools == some false &&
    readOnly input.toolName

/-- [設計] read-only 自動許可を無効にした場合は allow にしない。
allowTools 省略時の disabledReadPremise と合わせて用いる。
出典: `can disable read-only auto-allow`。テスト例の ask を一般化せず、deny も排除しない。 -/
def disabledReadGuarantee (result : Verdict) : Bool := result != .allow

end PermissionPolicyContract
