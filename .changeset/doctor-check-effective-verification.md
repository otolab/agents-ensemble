---
"@agents-ensemble/cli": minor
---

`ensemble doctor check` の実効確認を拡充しました。judge モデルが worker の registry で実際に引けるかの確認、空テンプレートの judge 設定の検出、config 読み込み警告の分類表示、agentDir の解決根拠と経路別実効値の表示、Node / pnpm バージョンと対象ディレクトリの stat 確認、cached auth の権限確認（stat のみ）を追加します。設定された Pi の `!command` 参照は既定で実際に起動して応答を確認します（値は表示しません）。実行させたくない場合は `--no-exec` でこのチェックだけを無効化できます。spawn スモークと LLM 実行は行いません。
