---
'@agents-ensemble/core': patch
'@agents-ensemble/cli': patch
---

未回答の open question があるときも、TTY（pane / stream）で回答ではない自由入力を通常の `operator.message` として送れるようにしました。Open questions 一覧の末尾に「自由入力（回答しない）」を Shift+↑/↓ の選択対象として加え、選択中は回答候補を出さず、質問を解決せずに送信します。`OperatorInputSubmitOptions` に排他的な `general` を追加し、既存の非解決送信経路を再利用します。非 TTY の単独質問への自動回答は従来どおりです。
