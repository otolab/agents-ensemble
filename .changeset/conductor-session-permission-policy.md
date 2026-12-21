---
"@agents-ensemble/core": patch
---

conductor の共通プロンプトに、permission の仕組みと自明な許可確認を減らす方針を明記しました。worker への指示で必要な許可の対象・操作・寿命を明示し、継続して必要な外部ディレクトリの読取は、提示範囲全体の影響を判断したうえで必要な範囲の読取 session 許可を選びます。judge と delegation envelope の既存の許可上限は変更していません。
