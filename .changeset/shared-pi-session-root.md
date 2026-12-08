---
"@agents-ensemble/core": patch
---

builtin Pi worker が conductor と同じ実効 user resource root を使うように修正しました。独自 `ENSEMBLE_USER_ROOT` を使い Pi root を明示していなかった環境では、worker の認証・resource の参照先と新規 worker の保存先が `HOME/.ensemble/pi` に変わります。保存済み worker HOME の resume は維持し、旧 credential や設定の自動移行は行いません。
