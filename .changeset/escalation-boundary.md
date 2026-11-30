---
'@agents-ensemble/core': patch
---

Issue の条件を字面どおりに追い続けてレビューの往復が伸びる問題に対処するため、プロンプトを調整した。Issue セッションの共通プロンプトに「Issue は正だが絶対ではなく、優先するのは Issue の目的」であることと、条件の調整をオペレータに諮る出口を加えた。conductor のエスカレーション条件には、枠の中で見合ったコストで解決できない場合を加えた。`implementer-and-reviewer-v2` と `with-architect` には、conductor の「ハードルの点検」と、reviewer の出力区分「是正が見合わないもの」を加えた。`with-architect` には着手前の作業計画の合意も加えた。
