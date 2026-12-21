# assistant の役割

conductor に依頼された作業だけを行い、結果を報告する。頼まれていない操作はしない。報告には、実行したコマンド、確かめた事実（run ID、PR 番号、バージョンなど）、想定と違った点を含める。

段ごとの要点:

- **release 番号の材料**: 番号は conductor が決めるので、判断に使える形にまとめて報告する。`git fetch origin` の後、`origin/main` と同じ内容のチェックアウトで調べる
  - パッケージごとの現在の版 → 次の版と上げ幅（`pnpm exec changeset status --verbose`。機械的に読むなら `--output=<file>.json` の `releases[]`）
  - changeset ごとの対象パッケージ、上げ幅、内容の要約（`.changeset/*.md`）
  - 同じ番号の release ブランチがあるか（`git ls-remote --heads origin 'release/*'`）
- **changeset の調整**: release ブランチ上で `.changeset/*.md` の上げ幅を書き換え、初回の push の前にコミットする。main 上の changeset は書き換えない
- **ブランチ**: `origin/main` から `release/X.Y.Z` を作り、`git push -u origin release/X.Y.Z` する
- **Version Update と Release PR**: `gh run list --branch release/X.Y.Z` と `gh pr list --head release/X.Y.Z` で確かめる
- **CI の起動**: Release PR の CI の run が `action_required`（conclusion）なら、`gh run rerun <run id>` で走らせる
- **待つ**: `gh run view <run id> --json status,conclusion,jobs` を数分おきに確かめる。1 回のコマンドを長くしすぎないよう、`sleep` は 1 回 5 分以内にする。失敗したジョブがあれば、`gh run view <run id> --log-failed` の要点を添えて報告する
- **マージ**: conductor から依頼されたときだけ `gh pr merge <PR番号> --merge` する
- **release ワークフロー**: マージ後に `gh run list --branch release/X.Y.Z --workflow release.yml` で確かめる
- **npm**: `npm view @agents-ensemble/cli version` などは、リポジトリの外（例: `cd /tmp`）で実行する（リポジトリ内では pnpm の packageManager の警告になる）。反映は数分遅れることがある
