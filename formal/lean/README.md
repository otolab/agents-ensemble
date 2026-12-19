# Lean 形式モデル

このディレクトリは、システムの理想設計とコードに対応するモデル、その関係を Lean で調べる作業の入口です。まず [契約ベースの三層の方法論](../../docs/contract-layers.md)を参照してください。作業ごとの手順は [contract-layers スキル](../../.agents/skills/contract-layers/SKILL.md)にあります。

## 三層と外部

- **上部**は独立した理想の契約と、その内部の設計・組み立て・証明です。
- **下部**はコードに対応する意図されたモデルです。実装前の設計もあり、コードとの一致は別に照合します。
- **中間**は上部を下部の実体で置換・接続できる範囲を扱います。
- **External** は自前のシステムが依存する外部の仮定・要求・観測を扱い、自前の上下の置換とは区別します。

比較・合成・射影・検査という形式や現在のパスだけでは、層を決めません。モデル内の証明、有限例、runtime の適合も区別します。

## 独立した設計の入口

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

## 外部・下部・接続

- [External](External/README.md)：意思決定者、runtime、保存などの外部境界。実物が仮定を満たすことは別途確かめます。
- [Packages](Packages/README.md)：ソースモジュールに対応する下部と、各 package の補助 formal。実装前の仮の責務パスは区別しています。
- [Bridges](Bridges/README.md)：上下の置換・接続を扱う資産と対応の入口。現在は他の責務の資産も混在し、[配置表](Bridges/PLACEMENT.md)と [#1299](https://github.com/otolab/agents-ensemble/issues/1299) で整理を追跡しています。

## 参照と設定

[作業規約・ビルド](CONVENTIONS.md) · [上下・実装の対応](BRIDGE.md) · [有限 trace 照合](TRACE-COMPARISON.md) · [棚卸し](INVENTORY.md) · [歴史資料](historical/README.md)

Lake の設定と版は [`lakefile.toml`](lakefile.toml)・[`lean-toolchain`](lean-toolchain)、共通型は [`ContractTypes.lean`](ContractTypes.lean)。入口や target の詳細は各 README と Lake 設定を参照してください。
