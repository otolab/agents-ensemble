import «core».src.escalation.Contract

/-! 下部の局所検査と #1327 最初の8例。TS の実行結果は別に記録する。 -/
namespace EscalationAnswerContractChecks
open EscalationAnswerContract

/-- [仮置き] 最初の ID・label・番号を比較する候補。 -/
def trialOptions : List Choice := [⟨"A", "Keep"⟩, ⟨"B", "Wait"⟩]

/--
[仮置き] 回答 `2` に対して、ID は位置0、label は位置0と1、番号は位置1を指す候補。
TS の優先順位を設計として採用せず、旧来の曖昧 label の約束との関係も見る。
-/
def trialConflictOptions : List Choice := [⟨"2", "2"⟩, ⟨"B", "2"⟩]

-- [仮置きの検査] 生文字列から計算した結果。TS の期待値ではない。
#guard trialChoice " B " trialOptions == some "B"
#guard trialChoice "Keep" trialOptions == some "A"
#guard trialChoice "2" trialOptions == some "B"
#guard trialChoice "Keep" [⟨"A", "Keep"⟩, ⟨"B", "Keep"⟩] == none
#guard trialChoice "2" trialConflictOptions == none
#guard trialAssent " はい " == .yes
#guard trialAssent "no" == .no
#guard trialAssent "は・い" == .unclear

-- 独立実行の出力。TS 側は同じ順の入力を公開 barrel に渡す。
#eval [trialChoice " B " trialOptions, trialChoice "Keep" trialOptions,
  trialChoice "2" trialOptions,
  trialChoice "Keep" [⟨"A", "Keep"⟩, ⟨"B", "Keep"⟩],
  trialChoice "2" trialConflictOptions]
#eval [trialAssent " はい ", trialAssent "no", trialAssent "は・い"]

-- 競合入力の前提を結果から推測せず計算する。
-- trialResolves は位置0と1に成立し、一意解決しない。
-- ambiguousLabel の witness は i=0,j=1, first=⟨"2","2"⟩, second=⟨"B","2"⟩。
-- ID だけを resolves と読む別の解釈なら位置0が一意だが、曖昧 label の条件も成立し、
-- choiceMeaning が some "2" と none を同時に要求する。元の条件式は変更しない。
#guard trialPositions "2" trialConflictOptions == [0, 1]
#guard trialMatches "2" "2"
#guard !(trialMatches "2" "B")
#guard trialNumber "2" 1

-- 比較の感度：候補内の別ID、yes/no を同一視しない。
#guard (some "A" : Option String) != trialChoice " B " trialOptions
#guard Assent.no != trialAssent " はい "

#guard choiceBoundary [] none
#guard choiceBoundary [⟨"A", "Keep"⟩] (some "A")

-- 照合の道具側で、関係が仮の候補外 ID と空候補での選択を拒むことを確認。
-- TS の局所関係チェックとの静的な並記であり、TS との自動差分ではない。
#guard !selectedIdInChoices [⟨"A", "Keep"⟩] (some "outside")
#guard !noSelectionForEmptyChoices [] (some "A")
#guard !choiceBoundary [⟨"A", "Keep"⟩] (some "outside")
#guard !choiceBoundary [] (some "A")

/-!
## 旧検査の移行記録

以下は #1324 で作成した移行記録（当時の「新しい記述」は条件付き関係のみの版を指す）。
#1327 ではこの記録も、#1324 の直接制約の実行検査6件も削除・置換していない。
#1324 の変更直前の `7bfca8e42efb6dffa9ed5abde44d93755eda3d2f` の
`ContractChecks.lean` にあった全 `#guard` を一つずつ記録したもの。旧計算モデルは
履歴にのみ残し、第二の下部として維持しない。各行は実行する検査ではない。

- `[観測]` は元 TS テストまたは後続の TS 観測テストに同じ入力・結果が残るもの。
  元テストの具体例はテスト作者の例であり、後続テストの期待は現行観測である。
  いずれも新しい条件付き約束からその結果が導かれたことは意味しない。
- `[評価不能]` は旧 Lean 限定の例で、新しい記述には生入力の評価器も
  `unmodeled` 値もないため、同じ問いを評価できないもの。製品が拒否・非選択・
  不明とすること、将来の対象外、または無意味な例であることを意味しない。
- `[観測・直接制約]` は観測に加えて、旧 `some` が候補内 ID かという部分を
  新しい `selectedIdInChoices` で表現できるもの。ただし具体的な結果の正しさや
  一意解決を導いたことにはならず、ここで TS との照合をしたわけではない。
  `none` の例は候補内 ID の検査では意味解釈を区別できないため `[観測]` とする。

元テストと同じ生入力・期待値:

[観測] interpretAssent "OK." == .known .yes
[観測] interpretAssent "okです。" == .known .yes
[観測] interpretAssent "no thanks" == .known .no
[観測] interpretAssent "どちらとも言えません" == .known .unclear
[観測・直接制約] interpretChoice "2" choices == .known (some "B")
[観測・直接制約] interpretChoice "Wait for review." choices == .known (some "B")
[観測] interpretChoice "unknown" choices == .known none
[観測] interpretChoice "Keep" [⟨"A", "Keep"⟩, ⟨"B", "Keep"⟩] == .known none
[観測] interpretChoice "A" [⟨"A", "Ship now"⟩, ⟨"a.", "Ship later"⟩] == .known none

版1bの仮説・未モデル化を調べる旧 Lean 例:

[評価不能] interpretAssent "YES。" == .known .yes
[評価不能] interpretAssent "👍" == .unmodeled

現行挙動の観測。版1bとの差は `58db1af5` と Issue #1311 に残る:

[観測] interpretAssent "了解待ち" == .known .unclear
[観測] interpretAssent "了解ですが拒否します" == .known .no
[観測] interpretAssent "no more" == .known .unclear
[観測] interpretAssent "okay" == .known .yes
[観測] interpretAssent "は。い" == .known .yes
[観測] interpretAssent "は・い" == .known .yes
[観測] interpretAssent "ＹＥＳ" == .known .yes
[観測・直接制約] interpretChoice "AB" [⟨"A-B", "x"⟩] == .known (some "A-B")
[観測] interpretChoice "" [⟨"", "x"⟩] == .known none
[観測・直接制約] interpretChoice "A-B" [⟨"AB", "x"⟩] == .known (some "AB")
[観測・直接制約] interpretChoice "A B" [⟨"AB", "x"⟩] == .known (some "AB")
[観測・直接制約] interpretChoice "が" [⟨"が", "x"⟩] == .known (some "が")
[観測・直接制約] interpretChoice "-2" [⟨"A", "x"⟩, ⟨"B", "y"⟩] == .known (some "B")
[観測・直接制約] interpretChoice "ｶﾞ" [⟨"ガ", "x"⟩] == .known (some "ガ")
[観測・直接制約] interpretChoice "①" [⟨"1", "x"⟩] == .known (some "1")
[評価不能] interpretChoice "ｻﾞ" [⟨"ザ", "x"⟩] == .unmodeled
[評価不能] interpretAssent "か゚" == .unmodeled

コード読解で広げた優先順位・無効番号。TS 側の観測テストと並ぶ例:

[観測・直接制約] interpretChoice "2" [⟨"2", "first"⟩, ⟨"B", "second"⟩] == .known (some "2")
[観測] interpretChoice "2" [⟨"2", "first"⟩, ⟨"B", "second"⟩] != .known (some "B")
[観測・直接制約] interpretChoice "2" [⟨"A", "2"⟩, ⟨"B", "second"⟩] == .known (some "A")
[観測] interpretChoice "a" [⟨"A", "a"⟩, ⟨"a.", "other"⟩] == .known none
[観測] interpretChoice "2" [⟨"A", "2"⟩, ⟨"B", "2"⟩] == .known none
[観測] interpretChoice "0" choices == .known none
[観測] interpretChoice "01" choices == .known none
[観測] interpretChoice "4" choices == .known none
-/

end EscalationAnswerContractChecks
