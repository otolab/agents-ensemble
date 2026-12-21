---
"@agents-ensemble/core": patch
---

builtin Pi worker のモデル判定４項目と system defer を保護済み workerHome に非同期保存し、conductor／worker の read_judge_records と list_judge_record_scopes から、検証済みの現行・保存 session／generation を取得できるようにしました。自 authorizer の実返却、公開 gate 結果の観測、共通 harness 境界の返送を別の事実として保持し、判定採用や実行完了を推測しません。通常の permission 審査と既存 CLI の request 単位集計・--review-log を維持し、取得時に過去判定を再評価しません。

保存は既存 judge config の recording（有効な設定で省略時は有効）で停止できます。permissionReviewLog:false は新しい判定記録を停止しません。理由には機微な引用が含まれ得るため、保存先と明示取得した会話履歴の共有に注意してください。停止しても既存記録は削除されません。
