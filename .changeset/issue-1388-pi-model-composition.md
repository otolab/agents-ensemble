---
"@agents-ensemble/core": minor
"@agents-ensemble/cli": minor
---

Pi model の user / project 定義を定義単位で合成し、組み込み・store・手書きモデルを同じ runtime で解決します。store-only custom provider は保存 credential があり、Pi の availability check を通る場合にモデル一覧へ表示します。provider command は readiness では実行せず、保存 credential command は Pi 標準の availability refresh に従います。形式不正な `models.json` は Pi の schema error を返します。

破壊的変更: `mergePiModelLayers` の公開 API を削除しました。`hasConductorAuth` / `hasPiConductorAuth` は Promise を返します。
