---
"@agents-ensemble/core": minor
"@agents-ensemble/cli": minor
---

TUI の worker 行／conductor 行の `in … / out …` 表示にコストを表示する。単価と token 内訳がそろう場合に推定コスト（`~$…`）を round 時点で固定して表示し、Cursor conductor では round 完了時に取得した実課金スナップショットを `$…` として表示する。`sessionUsage.cost` の定義と終了サマリは変更しない。
