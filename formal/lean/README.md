# Lean 形式モデル

このディレクトリは、システムの理想設計とコードに対応するモデル、その関係を Lean で調べる作業の入口です。まず [契約ベースの三層の方法論](../../docs/contract-layers.md)を参照してください。作業ごとの手順は [contract-layers スキル](../../.agents/skills/contract-layers/SKILL.md)にあります。

## 上部・外部・中部・下部

- **上部**：ツールごとの独立した外形から始める理想設計。外形に加え、その内部の設計・組み立て・証明を扱います。
- **外部 — [External](External/README.md)**：自前のシステムが依存する意思決定者・runtime・保存など、外部の仮定や契約を扱います。
- **中部 — [Bridges](Bridges/README.md)**：上部を下部の実体で置換・接続できる範囲を扱います。
- **下部 — [Packages](Packages/README.md)**：コードのモジュールと対になるモデル。主モデルの `src/` は製品の `packages/<package>/src/` と同型の構造に置きます。

## 上部：独立した設計の入口

| 設計 | 何を扱うか |
|---|---|
| [Ensemble](Ensemble/README.md) | 作業の場と席の骨組み、旧 dispatch Flow、独立した回復・停止などの設計 |
| [OperatorAgent](OperatorAgent/README.md) | 人と対話する入口、独立した二会話と共有スレッド、および既存の対話・入出力・取込みモデル |
| [WatchAck](Ensemble/WatchAck/README.md) | 一 report の send 後の ack と、理想の組み立て・限定的な置き換え |
| [RetryBudget](Ensemble/RetryBudget/README.md) | 自動 send の計上と停止理由 |
| [DispatchRecovery](Ensemble/DispatchRecovery/README.md) | reconnect・取消と dispatch の条件 |
| [Shutdown](Ensemble/Shutdown/README.md) / [SessionResume](Ensemble/SessionResume/README.md) | 停止と dispatch、Issue session の再開 |
| [ThreadDialogue](OperatorAgent/ThreadDialogue/README.md) | 二つの観測文脈と共有スレッドを介した対話 |
| [AssistantIO](OperatorAgent/AssistantIO/README.md) / [AssistantIngest](OperatorAgent/AssistantIngest/README.md) | assistant の入出力と watch 報告の取込み |

これらの現在の置き場や集約 import は、互いの親子関係や接続の証明ではありません。各入口に範囲と未接続を記します。

## 現在の配置と限界

Packages の補助ファイルは各 package の `formal/` に置き、実装前の仮の責務パスは対応するコードがないことを明示しています。下部とコードの一致、外部が仮定を満たすことは別途確かめます。

現在の Bridges には他の責務の資産も混在し、[配置表](Bridges/PLACEMENT.md)と [#1299](https://github.com/otolab/agents-ensemble/issues/1299) で整理を追跡しています。比較・合成・射影・検査という形式や現在のパスだけでは層を決めず、モデル内の証明、有限例、runtime の適合を区別します。

## 参照と設定

[作業規約・ビルド](CONVENTIONS.md) · [上下・実装の対応](BRIDGE.md) · [有限 trace 照合](TRACE-COMPARISON.md) · [棚卸し](INVENTORY.md) · [歴史資料](historical/README.md)

Lake の設定と版は [`lakefile.toml`](lakefile.toml)・[`lean-toolchain`](lean-toolchain)、共通型は [`ContractTypes.lean`](ContractTypes.lean)。入口や target の詳細は各 README と Lake 設定を参照してください。
