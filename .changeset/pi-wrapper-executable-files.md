---
'@agents-ensemble/core': patch
---

公開パッケージで builtin Pi worker が `permission denied` で起動しない問題を修正した。POSIX 用の Pi CLI 環境ラッパーを `publishConfig.executableFiles` に指定して tarball でも実行ビットを保ち、起動前に実行権を確認して不可なら対象パスを明示するエラーにした。
