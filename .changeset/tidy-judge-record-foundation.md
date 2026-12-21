---
"@agents-ensemble/core": patch
---

モデル判定の４項目と system defer を区別する scope 固定の保存基盤を追加し、builtin Pi worker の通常判定と conductor／worker の read_judge_records に接続しました。worker の通常審査は維持し、取得本体では過去判定を再評価しません。保存は judge config の recording（通常有効）で停止でき、permissionReviewLog:false とは別に適用します。gate／harness の後続事実や再開経路の網羅は引き続き接続途中です。
