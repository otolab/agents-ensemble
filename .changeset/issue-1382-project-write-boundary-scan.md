---
"@agents-ensemble/core": patch
---

setup / auth / models の書込み前チェックが、project `.ensemble` 全体を再帰走査していたのをやめ、書込み先とそのアンセスターの実体解決だけで project root との重なりを判定する形に変更しました。ツリーの肥大に比例する遅延がなくなります。project 配下の symlink のリンク先である外部ファイルを user 書込み先にしている構成は、従来検出していた保護の対象外になります（`docs/pi-conductor-setup.md` 参照）。
