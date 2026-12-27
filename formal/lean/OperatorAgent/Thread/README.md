# 共有 Thread の外形と具体モデル（#1303）

operator と assistant の独立した会話をつなぐ共有媒体について、個別 Thread とシステム全体の外形を分ける。[利用の文脈](https://github.com/otolab/agents-ensemble/issues/1303#issuecomment-7861982227)と[人との認識合わせ・改訂計画](https://github.com/otolab/agents-ensemble/issues/1303#issuecomment-7862031388)を出発点とする。general は普通の Thread であり、システム側が指定・常設し archive を禁止する。

| ファイル | 対象 |
|---|---|
| [Interface.lean](Interface.lean) | 独立した個別・全体の外形。`Interface` は書込み時刻の観測を含み、`Untimed` とその保証は時刻を要求しない三群の対象部分。具体 `ThreadDialogue` は import しない。 |
| [ThreadDialogue.lean](ThreadDialogue.lean) | 既存基底モデルを用いた `Untimed` の具体充足、条件の保存、操作・履歴の射影と有限例。親子詳細化や下部置換ではない。 |
| [Storage.lean](Storage.lean) / [StorageChecks.lean](StorageChecks.lean) | 既存の親 Thread・保存 Mock と Sync／Read の限定接点・条件付き定理と有限例。実保存・親全体の詳細化ではない。 |

## 保存・既読と External の接点（#1314）

`External.Storage.IO State World` は状態全体の完了済み同期更新、読取り、他の更新を含まない停止と、一回の更新途中の停止を別に表す。`Laws` は同期成功が指定状態を確定し、既知失敗は以前の確定状態を保つことを要求する。確定状態を返す読取りを**関係として提供**し、完了した読取りはその状態を返す。読取り関係が空なら充足できない。これは操作の提供可能性であり、期限内の完了・実媒体の回収必達ではない。書込み関係は空でも法則を満たし得るため、一般の書込み可能性や成功必達は主張せず、別に四操作の非空な有限経路を示す。

他の更新を含まない通常停止は確定状態を保つ。更新途中の停止では、その一回の更新の前か指定された後のいずれかとなることを要求し、どちらかは決めない。`completedWriteBeforeOrAfter` は完了した成功／既知失敗の帰結で、途中停止に関する定理ではない。途中停止の条件は ADR の方向を具体化する理想 IO への要求であり、#1205 の確定済み状態の引継ぎとは別段階。理想 IO への従来の要求の採否は [#1314 の最終記録](https://github.com/otolab/agents-ensemble/issues/1314#issuecomment-7878595251)を参照する。新しい外部条件の採用や実媒体への適合を意味せず、未確定操作の結果を既存 restart が識別・回収・解決するとも言わない。

`toMock` は既存 `Mock` の型を変えず具体外形と `Laws` を載せるだけである。`Connection.storage` は親の `Components.storage` との**構造的なスロット一致**であり、採用する振る舞いの条件充足を別に要求する。`history` は親 Thread の時刻を忘れた全体履歴の観測射影であり、親操作の詳細化や実際の観測供給ではない。`exampleConnection` は既存 `ThreadDialogue.system` と単純な保存例で条件の両立を示すが、人工的な単位時刻であり、時刻付き外形の充足・実時計・親全体の詳細化ではない。Ensemble が新条件を採用するとは主張しない。

| 範囲 | 新しい関係・結果 | 境界 |
|---|---|---|
| 同期書込み | `WriteStep` は既存 Sync の四種の有効操作と外部の同じ更新・結果を結ぶ。`writePreserves` は成功・既知失敗で開始時の一致から終了時の一致を導く。`appendCommitted` は更新後の抽象 pull と親の履歴射影を結ぶ。 | 後状態の一致を仮定せず導く。停止・理由付き拒否は同期保存を試みる関係の外。 |
| 停止・再開・pull | `stopPreserves` と `writeStopResume` は通常停止での一致保存と、提供される外部読取りを使う再開を示す。`installLoaded` は読んだ値を停止中 view に明示的に入れ、`ResumeStep` は既存 Read の再開を使う。`resumeThenPull` は対象存在の下、実際にその値から投稿を pull する。 | 未確定操作の回収・解決、実媒体の必達、時刻や実 runtime の対応ではない。 |
| 既読位置 | `PositionWriteStep` は既存 `recordPosition` の有効条件、別の外部書込みの成否と保存状態を結び、`positionWritePreserves` が一致を示す。稼働中位置と `Durable.readPositions` は別。 | 保存は best effort。位置単調性や未読不消失を要求しない。pull 自体と同時保存する既存 Read の分岐全体の合成ではない。 |

`StorageChecks` は作成→定義変更→追記→archive の成功、停止、外部読取り、読み込んだ状態の再開と pull を一続きの有限例で検査する。同じ外部例は有効操作の既知失敗も許す。既存 `ReadChecks` の相手・自己投稿を使い、位置保存成功／保存せず停止した後の読取りと再開を比較する。後者では相手投稿だけが再び未読になる。これらは理想例であり、実装の到達性ではない。

中間の [ThreadStorage.lean](../../Bridges/ThreadStorage.lean) は、上部・External と保存下部の同期追記について、Thread ID・投稿者の順序付き履歴の開始時対応から成功／既知失敗後・通常停止再開後の対応を導く。対象・結果の相関、落とす情報と非空の連続例は [対応説明](../../Bridges/ThreadDialogue.md#スレッド保存の局所対応1205) を参照。本文・既読位置や全操作の置換は示さない。

読取り提供、成功結果と指定状態の対応、読取りの正確さ、および更新途中の停止後に全体が前か後となる理想 IO の要求は、上記 #1314 の合意を参照する。新しい外部条件や全システムへの拡張を採用したものではなく、実際の保存先の適合は未検証。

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
