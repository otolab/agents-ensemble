# ADR 0106: `ensemble run` で worker の worktree 隔離を選べるようにする

- Status: accepted
- Date: 2026-12-18
- Related: [Issue #1283](https://github.com/otolab/agents-ensemble/issues/1283)

## Context

[ADR 0085](0085-ensemble-run-workspaces-and-notes.md) は、Issue を使わない run では新しい worktree を作らず、worker とオペレータが起動時の cwd を共有すると決めた。調査用途には簡単だが、worker に変更を任せると、オペレータの未コミット変更と混ざる。既存の利用方法を変えずに隔離を選べるようにしたい。

## Decision

ADR 0085 の「run では worktree を作らない」という判断を部分的に置き換える。新規 run の既定は引き続き in-repo とし、`--worktree isolated` を指定した場合に限り、worker の cwd を別の Git worktree にする。`session.worktree` は run の既定を変えない。conductor cwd は変えず、これは OS sandbox ではない。isolated では profile の `workers[].workspace` を拒否する。

初回 slug から worktree path と branch を決め、workspace 内にその対応を保存する。Git の登録と repo・path・branch が一致する場合だけ再利用する。名前変更では対応情報を workspace とともに移動し、worktree と branch は改名しない。対応情報がない既存物は採用せず、衝突や不整合は理由を示して失敗する。

新規 branch の作成元は Issue 用の既存処理を使う。origin の既定 branch を fetch できればその tracking ref を、remote 不在または fetch 失敗時はローカル HEAD を使う。未コミット変更はコピーしない。再利用・再開時は fetch や同期をしない。

session store に mode を保存し、再開時は保存モードを引き継ぐ。旧 store は in-repo と扱う。明示した mode が保存モードと異なる、対応情報がない、登録が一致しないなどの場合は失敗し、別名の復旧先を作らない。run の worktree は終了方法や変更の有無にかかわらず自動削除しない。

## Consequences

隔離を選んだ worker はオペレータの作業ツリーと別の cwd を共有できるが、ファイルへのアクセス自体を制限するものではない。不要になった worktree は利用者が内容を確認して管理する。保存に失敗した場合も worktree を残すため、確認・手動対処が必要になり得る。path・branch と Git 登録の照合は、削除後に同名で再作成された worktree の世代までは判別しない。
