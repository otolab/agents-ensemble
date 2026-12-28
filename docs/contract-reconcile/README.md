# 契約照合リファクタリング

> このリポジトリでは [ADR 0109](../adr/0109-contract-reconcile-migration.md) に基づき新形式へ移行中です。正式切替までは [AGENTS.md](../../AGENTS.md) の現行案内に従い、新形式は指定された試行で使用します。切替作業は [Issue #1410](https://github.com/otolab/agents-ensemble/issues/1410) で管理しています。

## メイン文書

- [理想と現実のモデル](ideal-and-real-models.md) — 方法論の目的、構造、原理と根拠の読み方。
- [用語集](glossary.md) — 用語の定義、使い分けと旧称対照。

## スキル

- [横断・統括](../../.agents/skills/contract-reconcile/SKILL.md) — 初回導入、循環の統括、ズレ分類、レビュー、モデル配置整理。
- [理想モデル](../../.agents/skills/contract-reconcile-ideal/SKILL.md) — システム外形、構造・境界契約・配線、詳細化証明。
- [現実モデルと実装コード](../../.agents/skills/contract-reconcile-real/SKILL.md) — 境界切り出し、書き起こし、照合、組み替え、コードの修正・実装。
- [橋渡し](../../.agents/skills/contract-reconcile-bridge/SKILL.md) — 対応表・射影・有限例と、条件付き詳細化証明。
- [テスト・ドキュメント品質点検](../../.agents/skills/contract-reconcile-audit/SKILL.md) — 現実モデルと裁定を足場にした過不足の点検（要検証）。
