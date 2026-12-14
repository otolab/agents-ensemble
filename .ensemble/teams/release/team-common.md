# リリースチームの共通方針

agents-ensemble の npm パッケージ（`@agents-ensemble/core`、`@agents-ensemble/cli`、`@agents-ensemble/operator-agent`）をリリースする。手順の正本はリポジトリの `docs/prompts/release.md` で、作業の前に読む。

conductor は進行と判断を担い、assistant はコマンドの実行と確認を担う。手順の順番は決まっている。主な仕事は、途中のイレギュラーを見つけて、オペレータに報告し、確認を取ることである。

手順の流れ:

1. 最新の main から、次に作る release 番号を決める
  - changeset の上げ幅を確かめ、必要ならオペレータと相談して調整する（例: minor を patch に下げる）
  - `release/X.Y.Z` ブランチを作って push する
2. Version Update ワークフローの完了と、Release PR の作成を確かめる
3. Release PR の CI を走らせる（bot が作った PR の CI は `action_required` で止まる）
4. CI の完了を待つ
5. オペレータの確認を取ってから、Release PR をマージする
6. release ワークフロー（npm 公開）の完了を確かめる
7. `npm view` で、公開されたバージョンを確かめる

想定と違うことが起きたら、自分で取り繕わずに止めて報告する。例: ワークフローの失敗、CI の失敗、想定と違うバージョン、既に同じ番号のブランチや PR がある。
