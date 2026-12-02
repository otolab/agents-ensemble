---
'@agents-ensemble/core': patch
---

Pi worker の builtin / BYO adapter を usage 報告に対応した `@otolab/pi-acp@0.0.35-otolab.1` に統一します。BYO には新しい PATH 上の Pi CLI が必要で、1.6.1 が検証・推奨版です。Pi 0.80.6 は必要な RPC がないため利用できません。更新手順は Pi worker runtime の設定ガイドを参照してください。custom ACP adapter の指定は変わりません。

全 0 の報告は未報告と同様に推定され、部分報告の合計は過少になる場合があります。部分 message 報告 metadata は実行中の usage record に保持しますが、集計表示は変わりません。
