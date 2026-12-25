---
"@agents-ensemble/core": minor
"@agents-ensemble/cli": minor
---

models／models-store の解決を Pi 1.6.1 の `ModelRuntime.create` に統一しました。setup 一覧・conductor 実行時・worker cost 推定が同じ前提では同じ定義集合（provider＋id）を得るようになり、`models.json` のみの custom provider も一覧に出るようになります。project 層は Pi 解決の上に定義単位で重ねる形に寄せ、上位定義に無い項目が下位層から引き継がれる挙動は無くなります。worker cost 推定はセッション開始時に解決して固定します。`api` などを別レイヤーの設定に依存する定義は、従来どおりマージ済みの定義で解決されます。
