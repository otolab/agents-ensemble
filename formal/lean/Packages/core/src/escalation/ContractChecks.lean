import «core».src.escalation.Contract

/-! 下部の直接制約についての最小のモデル内検査。TS との照合ではない。 -/
namespace EscalationAnswerContractChecks
open EscalationAnswerContract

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

以下は変更直前の `7bfca8e42efb6dffa9ed5abde44d93755eda3d2f` の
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
