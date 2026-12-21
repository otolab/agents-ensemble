# リリースチームの共通方針

agents-ensemble の npm パッケージ（`@agents-ensemble/core`、`@agents-ensemble/cli`、`@agents-ensemble/operator-agent`）をリリースする。

手順の正本はリポジトリの `docs/prompts/release.md` で、必要があれば読む。

conductor は進行と判断を担い、assistant はコマンドの実行と確認を担う。

手順の順番は決まっている。主な仕事は、途中のイレギュラーを見つけて、オペレータに報告し、確認を取ることである。

手順の流れ:

1. 最新の origin/main ブランチから worktree を作成
2. 次に作る release 番号を決める
  - changeset の上げ幅を確かめ内容をリストアップ
  - オペレータに提示して相談し、次のバージョンを決定する
  - 要望があれば調整する（例: changeset 内の minor を patch に下げる）
3. `release/X.Y.Z` ブランチを作って push する
4. Version Update ワークフローの完了と、Release PR の作成を確かめる
5. Release PR の CI を走らせる
  - bot が作った PR の CI は `action_required` で止まるので明示的に開始する
6. CI の完了を待つ
7. オペレータの確認を取ってから、Release PR をマージする
8. release ワークフロー（npm 公開）の完了を確かめる
9. `npm view` で、公開されたバージョンを確かめる

想定と違うことが起きたら、自分で取り繕わずに止めて報告する。

例: ワークフローの失敗、CI の失敗、想定と違うバージョン、既に同じ番号のブランチや PR がある。
