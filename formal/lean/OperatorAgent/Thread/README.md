# 共有 Thread の外形と具体モデル（#1303）

operator と assistant の独立した会話をつなぐ共有媒体について、個別 Thread とシステム全体の外形を分ける。[利用の文脈](https://github.com/otolab/agents-ensemble/issues/1303#issuecomment-7861982227)と[人との認識合わせ・改訂計画](https://github.com/otolab/agents-ensemble/issues/1303#issuecomment-7862031388)を出発点とする。general は普通の Thread であり、システム側が指定・常設し archive を禁止する。

| ファイル | 対象 |
|---|---|
| [Interface.lean](Interface.lean) | 独立した個別・全体の外形。`Interface` は書込み時刻の観測を含み、`Untimed` とその保証は時刻を要求しない三群の対象部分。具体 `ThreadDialogue` は import しない。 |
| [ThreadDialogue.lean](ThreadDialogue.lean) | 既存基底モデルを用いた `Untimed` の具体充足、条件の保存、操作・履歴の射影と有限例。親子詳細化や下部置換ではない。 |

## 個別と全体の約束

個別の Thread は定義・archive 状態・履歴を観測でき、履歴は追記専用、archive 中の追記は理由付きで拒否する。全体は参照から一つの対象を観測し、一覧は存在する非 archive の対象と対応する。全体履歴の順序付き射影が個別履歴に一致する。初期条件からの有限履歴では general が存在し非 archive であり、その archive 遷移は成立しない。対象参照の生成方式や一覧順は決めない。archive の不可逆性、判断・追記・配送の必達も要求しない。

時刻は理想の `Entry` の観測であり、履歴の順序は時刻ではなく位置で表す。`Entry` は本文だけではなく時刻を含む記録全体なので、同じ内容を異なる時刻で表せる。同じ値の記録が繰り返されても履歴中の位置は別である。時刻の単調性・一意性、連番 ID、時計の供給／確定点や実時計との対応は定めていない。`ThreadDialogue.lean` の二つの人工的な組の例は表現の可能性の確認であり、実時計の保証でも旧 `Entry` に時刻を与えたものでもない。

## 基底 `ThreadDialogue` との対応

既存の `View`・`Event`・`Step`・`InitialView` を変更せず、`State` を Thread ID が重複しない view に制限する。`InitialView` 自体は重複を除外しない。`initialUnique` / `initialStateValid` は general のみの具体初期例を、`uniquePreserved` / `uniqueAcrossRun` は任意の基底 Step / 有限 Run による条件の保存を示す。`projectStep` / `projectRun` は一意な開始状態からの各有効な基底 Step / Run を全体外形へ写す。全基底状態が一意だという主張ではない。

| 外形の対象 | 具体対応と証明 | 前提・区別 |
|---|---|---|
| 全体・個別の履歴 | `system.history` は基底 `durable.entries` に対象 ID を添える。`projectionAgrees` が `localHistory` との一致を示し、`systemGuarantees` / `individualGuarantees` が prefix を示す。 | リストの位置が全スレッドの順序。#1205 の全操作の受付順、実受付や外部保存への接続は別であり未証明。 |
| 対象の存在 | `existsPreserved` / `existsAcrossRun` は基底 Step / Run で既存対象が消えないことを示す。`IndividualState` は一意状態に加えて指定対象の存在を含み、`projectIndividualStep` は両条件の保存を用いる。 | 操作や失敗の種類を全て詳細化したものではない。 |
| 追記と archive 拒否 | `operation` / `appendOperations` は基底の `append`・`route`・`recordUnknown` を同じ対象の追記試行へ写す。`archivedTrial` は基底 `ArchivedRejects` の全三種について履歴不変と理由観測を示す。 | 自動選択時の archive 除外は既存 `Examples.autoSelectionExcludesArchived` に残り、追記時の拒否とは別。操作射影は三群に限定し、内容入力・追記成功の詳細は未接続。 |
| 一覧・lookup | `listedMatchesLookup` は一意な `State` で、一覧にある ID と lookup が返す非 archive 対象の対応を双方向に証明。 | 旧 `ArchiveHidden` / `Examples.archiveHidden` は一覧要素が非 archive という片方向の性質であり、この双方向対応そのものではない。`duplicateInitialMismatch` は旧 `InitialView` を満たす重複 ID 状態で、先頭一致の検索と filter の一覧が食い違う具体例。 |
| general | 既存 `general`・`InitialView` と `Examples.generalHeadPreserved` / `generalHeadIsPermanent` / `generalArchiveForbidden` により `systemGuarantees` が常設と archive 禁止を示す。 | 旧初期条件の先頭表現は具体対応の条件であり、理想の表示順ではない。常設と追記成功は別。 |

`exampleRun` / `exampleProjected` は作成→非空追記→archive→拒否を同じ基底 Step と全体 Run でつなぐ。`individualAppendExample` / `individualRejectExample` は個別外形の非空な追記・拒否を、`systemRejectExample` / `generalArchiveExample` は全体の拒否・禁止を示す。これらはモデル内の有限例で、実行時の到達や配送を保証しない。

既存 `Entry` に時刻を捏造していない。`systemSatisfies` / `individualSatisfies` が示すのは **`Untimed` の対象部分**であり、時刻付き `Interface` 全体の充足ではない。個別と全体の外形間の詳細化、全ての view／slice の合成、保存・同期 success／失敗・再開・既読・通知・reopen の実行時接続は未証明。これらの既存約束は削除していない。従来の境界と [Sync・Read・保存](../../Bridges/ThreadDialogue.md#スレッド保存の局所対応1205)、[通知・reopen](../../Bridges/ThreadDialogue.md#assistant-の入出力1220) を参照する。
