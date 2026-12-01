# ADR 0092: dispatch 形式化の二層（上・下）と index モジュール単位の Lean 契約（叩き）

- Status: proposed
- Date: 2026-12-01
- Related: [ADR 0086](0086-lean-formal-model-for-dispatch-flow.md), [Issue #848](https://github.com/otolab/agents-ensemble/issues/848)

## Context

[ADR 0086](0086-lean-formal-model-for-dispatch-flow.md) は、Lean 4 を dispatch フローの**中間言語**として `formal/lean/` に置き、抽象仕様（`Flow/Spec`）と集約 As-Is モデル（`Ensemble/AsIs/`）、将来の差分オラクル（`Oracle/`）までを含む構成を決めている。Phase 0 以降、`Ensemble/AsIs/` と `Composition` により、現行 TypeScript の写しと横断接続の試作が進んでいる。

ここで足りないのは、**ボトムアップ層の置き場と作業の意味**である。次の整理は、設計レビューと Issue 起票の認識合わせを踏まえたものであり、本 ADR はその判断の**叩き**として `proposed` で置く。

### 本取り組みが目的としないもの

- 凍結したアーキテクチャや、実装を拘束する「完成設計書」を先に作ること
- rewriting や観測射影における **confluence（合流性）** と混同した「全体が一つの写像に閉じる」証明
- 抽象仕様と実装が、短期的に **完全同一の正本一つ**に融合することを前提にすること

conductor / operator-agent はプロセスが分かれ、非同期・観測の欠落・同名異義が残る。そのため、単一の `observe` で実装全体を閉じることは、現状の作り方では前提にしない。

### 本取り組みの目的（作業の種類）

Lean は **既存 TypeScript の記述、リファクタ、証明の段階的追加**の媒体として使う。中心は **緩い構造理解**であり、LLM と人が「どの境界で何が起きうるか」を executable に共有することである。証明はシステム全体から一気にではなく、**書ける単位から**積む。

### 中間合流型（meet-in-the-middle）での三層

文献における [platform-based design の meeting-in-the-middle](https://www.cs.columbia.edu/~luca/research/pbdes.pdf) は、仕様の段階的 refinement（上から）と、実装候補の抽象化（下から）が、**中間の層で接続されていく進め方を指す。本リポジトリではこれを **中間合流型**と呼ぶ。

| 層 | 内容 | 現状の例 |
|----|------|----------|
| **上** | 統合された仕様・**システム全体の振る舞い**の整理と証明の進行 | `formal/lean/Ensemble/Flow/Spec.lean` 等（記述は開始済み。中間寄りの内容が混ざっていても、下の層の作業とは切り離して進める） |
| **下** | **`index.ts` モジュール**ごとのインターフェースと**外部契約**の記述、モジュールレベルの証明 | 本 ADR で規約を定める（未整備） |
| **中間** | **モジュールの外部契約の接続**（上のイベント・観測と、下の export・境界 step の対応） | 形式は**未定**（Lean である必要はない）。短期・中期・長期で厳しさを変える **ルート**であり、現時点で深く設計しない |

上と下は **並行**して進められる。中間が未整備でも、どちらか一方を止める必要はない。中間は「接続すべき場所」だが、**接続が未完成であること自体は想定内**である。

`Ensemble/AsIs/Composition` 等は、中間への**早い試作**であり、本 ADR 時点では中間層の正本とはみなさない。

### 下の層が直面する制約

現行 TypeScript は、`index.ts` の export 境界と、Lean で素直に書ける同期コアが一致していない箇所がある（長寿命ループ、副作用、主体横断）。したがって **契約 Lean を先に置くだけでは足りず**、**Lean で記述できる形へコードを整理するリファクタ**が同じ作業束に含まれる。

`formal/lean/Ensemble/AsIs/` に集約された写像は移行期の資産である。下の正本は **`index.ts` と同階層の co-located Lean** に移す。全面移行の完了を本 ADR の条件にはしない。

### [ADR 0086](0086-lean-formal-model-for-dispatch-flow.md) との関係

0086 は Lake パッケージの置き場、Phase、Oracle/DRT の方向を決めている。本 ADR は **0086 を置き換えない**。0086 が触れていない **ボトムアップのモジュール境界・ファイル命名・リファクタ順**を補う。将来的に Oracle/DRT を足す場合も、**下の契約が index モジュールで揃っていること**が前提になる。

## Decision

### 1. ボトムアップのモジュール単位

- **モジュール**とは、`packages/**/src/**/` 配下で **`index.ts` があり、その export が当該モジュールの public API となるディレクトリ**とする。
- モジュールの Lean 契約は、原則として **`index.ts` から export される API**を対象とする。
- 境界がまだ `index.ts` で切られていないがモジュール化したいディレクトリは、**`index.ts` の追加・export 整理をリファクタに含めてよい**。

### 2. co-located Lean の配置と命名

各 index モジュールでは、**初期状態で必ず `index.ts` と同じディレクトリに Lean を 2 本置く**。

| ファイル | 役割 |
|----------|------|
| `index.contract.lean` | 外部契約（export 対応、モジュールが更新する状態、境界上の同期遷移、外部入力、未モデル化の docstring 明示） |
| `index.spec.lean` | モジュール局所 Spec（`#guard`、小定理など） |

**2 本のみの間はサブディレクトリを切らない。** 同モジュール内で Lean がさらに増えるとき（目安: 3 本目以降、または分割によりファイルが増えたとき）に限り、**当該モジュール直下に `formal/` を切ってよい**。

### 3. Lake ビルド

ルート `formal/lean` の Lake 設定は、ビルド対象に少なくとも次を含める（実装は follow-up PR でよい；本 ADR は方針の記録）。

- `packages/**/src/**/index.contract.lean`
- `packages/**/src/**/index.spec.lean`
- 任意: `packages/**/src/**/formal/**/*.lean`

### 4. 作業順（下の層）

パイロット index モジュール 1 つについて:

1. 対象 `index.ts` のパスを作業記録上で固定する  
2. TypeScript を契約記述可能な形に整理する  
3. `index.contract.lean` と `index.spec.lean` を追加する  
4. `lake build -- --wfail` を通す  

既存 `Ensemble/AsIs` との重複は、co-located を正本とし、集約側は移行期のみ参照または re-export する。

### 5. 中間層

中間層の表現言語・正本の置き場は **本 ADR では決めない**。モジュール外部契約の接続表現は、上・下が進んだ段階で別 ADR または Issue に記録する。

## Consequences

### 良い点

- dispatch 周辺の形式化が、**システム全体の写像試作だけ**に偏らず、**リファクタと結びついたモジュール契約**として進められる。
- 上（`Flow/Spec`）と下（index 契約）を **並行**でき、中間未整備で下を開始できる。
- `index.ts` という既存の export 境界に揃えるため、TypeScript 側の「モジュールとは何か」が明確になる。

### 悪い点・コスト

- パイロット以前から、`Ensemble/AsIs` と co-located の**二重保守**が一時的に発生しうる。
- `lakefile.toml` と CI の更新が必要（0086 Phase 2 より前でも、パス収集の変更は入る）。
- `index.ts` が巨大なモジュール（例: `packages/operator-agent/src/index.ts`）は、契約化前に **export 分割リファクタ**が要る。

### フォローアップ（本 ADR 単体では完了しない）

- `formal/lean/README.md` に本 ADR へのリンクと、`index.contract.lean` / `index.spec.lean` / `formal/` 昇格規則を記載する。
- パイロット index モジュールを 1 つ選び、リファクタ + 2 Lean ファイルを入れる（Issue 正本）。
- 中間層の形式が固まり次第、接続の ADR または Issue を起票する。
- 0086 の Oracle/DRT を進める場合、下の契約ファイルを差分テストの粒度の参考にする。

## 参考（用語の出典）

- Platform-based design の meet-in-the-middle: Carloni & Sangiovanni-Vincentelli, [Platform-Based Design for Embedded Systems](https://www.cs.columbia.edu/~luca/research/pbdes.pdf)
- Lean 中間言語 + 本番コードを別物とし差分で寄せる例: AWS, [How We Built Cedar: A Verification-Guided Approach](https://arxiv.org/html/2407.01688)（[ADR 0086](0086-lean-formal-model-for-dispatch-flow.md) が参照）