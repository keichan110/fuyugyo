# Worker の Sentry 通知

Worker の fetch・scheduled・queue を `@sentry/cloudflare` の `withSentry` で監視する。SPA の設定は [sentry-browser.md](./sentry-browser.md) を参照。

## 設定

- Sentry プロジェクトはブラウザと共通の 1 つで、DSN も同じ値を使う。Release ワークフローが GitHub Actions のリポジトリ変数 `VITE_SENTRY_DSN` を `SENTRY_DSN` として `wrangler deploy --var` で渡し、Cloudflare Worker の Vars に反映される。
- `wrangler.toml` には `SENTRY_DSN` を定義しない。そのためローカル開発・テスト・E2E では既定で無効になる。本番以外からは通知しないため、`.dev.vars` にも DSN を設定しない。
- `--var SENTRY_DSN` を付けずに手動デプロイ（`pnpm run deploy` など）すると、Worker の Sentry が無効になる。本番へは Release ワークフローを使う。変数が未登録の場合、Release ワークフローは検証ステップで失敗する。
- `SENTRY_RELEASE` は Release ワークフローがデプロイ対象のコミット SHA を `wrangler deploy --var` で渡す。SPA と同じ SHA になる。
- DSN が空・未設定なら通知を無効にする。
- テストでは `vitest.config.ts` のバインディングで `SENTRY_DSN` を空に上書きし、念のため通知を無効にする。

すでに Cloudflare に同名の Secret を登録済みの場合は、Vars と競合するためリリース作業時に削除してからデプロイする。SDK の送信に `SENTRY_AUTH_TOKEN` は不要。ソースマップのアップロードに使う `SENTRY_AUTH_TOKEN` は引き続き GitHub Actions Secrets で管理する。

## 通知対象

- 中央 `onError` で捕捉した通常の例外と 500 以上の `HTTPException`。4xx・リダイレクトは通知しない。レスポンス形式は変更しない。
- LINE の token・profile API の非 2xx。エンドポイントと HTTP ステータスだけを付ける。token API の 400 `invalid_grant` は使用済み・期限切れ認証コードとして除外し、他の認証設定エラーや 5xx は通知する。
- 天気取得の失敗と、失敗ログの D1 保存エラー。HTTP ステータスが得られた場合はタグに付ける。
- ハンドラ外へ伝播する例外は SDK のラッパーが捕捉する。Cron は処理完了後に通知を flush する。

SDK の連続重複除外（Dedupe）は、Worker 全体で無効にしている（`enableDedupe: false`）。同じ失敗が続いても件数を数えるためで、キュー以外の障害でも同一イベントの記録数が増える場合がある。

## 送信データ

SDK v11 の `dataCollection` でユーザー情報・Cookie・HTTP ヘッダ・本文・URL クエリの自動収集を無効化する（旧 SDK の `sendDefaultPii: false` に相当）。さらに送信直前に request と breadcrumbs を削除し、OAuth コード・招待トークン・JWT がそれらを通じて送信されることを防ぐ。認証後に設定する user は内部 ID のみ。LINE のエラー本文、プロフィール、アクセストークンは通知に付けない。トレース・Replay・ログ転送は有効化しない。

## メール通知

Sentry プロジェクトで Issue Alert を作成し、以下を設定する。

1. トリガーは **新しい issue が作成されたとき** と **解決済み issue が再発したとき** のいずれかに一致する条件にする。
2. アクションは担当者または担当チームへのメール通知にする。受信先アカウントのメール通知設定も確認する。
3. 既定の頻度・件数ベースの通知ルールがあれば見直し、今回の方針と重複する通知を止める。

この設定はリポジトリの変更だけでは反映されない。Sentry 管理画面での作業が必要。

## 本番確認

DSN 登録とリリース後、機密情報を含まないテスト例外を一時的な検証環境で発生させ、イベントの release がデプロイ SHA と一致すること、request・breadcrumbs・個人情報がないこと、新規・再発のメールが届くことを確認する。恒久的な公開テストエンドポイントは設置しない。

## 死活監視（Uptime Monitor）

Sentry 管理画面での設定が必要。Sentry プロジェクトで以下を設定する。

1. **Monitors** から **Uptime Monitor** を作成する。自動作成された監視がある場合は先に確認し、重複して追加せず対象 URL を変更する。
2. URL は実際に利用者がアクセスする本番のオリジンに `/api/health` を付ける。`wrangler.toml` の `APP_URL` はローカル向けのため、その値を流用しない。
3. Method は `GET`、Interval は `5 minutes`、Timeout は `10 seconds`、Failure Tolerance は `3`、Recovery Tolerance は `1` にする。認証ヘッダや Cookie は不要。正常時の HTTP 200 を確認する。
4. downtime の issue に一致する Alert を作成し、担当者・担当チームへメールを送るアクションを設定する。受信先のメール通知設定も確認する。

`/api/health` は既存のまま D1 にアクセスしない。ここでは Worker の応答を確認し、D1 の異常はユーザー操作・天気取得のエラー通知で検知する。

## 天気取得の定期実行監視（Cron Monitor）

Cron Trigger は毎時23分の1本だけで、`scheduled` が予定時刻の JST の曜日と時から実行するジョブを選ぶ（`src/server/scheduler.ts`）。ジョブごとに `captureCheckIn` で開始時に `in_progress`、完了時に `ok` または `error` を送る。同じチェックイン ID で開始と完了を紐付ける。監視は最初のチェックインで作成され、以後もコードから設定を更新する。

### スケジュール

Worker と Sentry のスケジュールは別々に持つ。Sentry はジョブの実行時刻だけを期待するため、毎時の Cron Trigger とは異なる。

| 対象                                        | スケジュール                      | 内容                                                                 |
| ------------------------------------------- | --------------------------------- | -------------------------------------------------------------------- |
| Worker の Cron Trigger                      | `23 * * * *`（UTC）               | 毎時23分に起動し、対象ジョブがない時間は何もしない                   |
| `weather-fetch` の実行時刻                  | JST 1・4・7・10・13・16・19・22時 | 予定時刻の JST の時で選ぶ。JST 0時は対象外                           |
| `availability-request-reminders` の実行時刻 | JST 0時台                         | 回答依頼の催促。日付が変わった直後に判定する                         |
| `notification-retention` の実行時刻         | JST 3時台                         | 作成から90日を過ぎた通知の削除。毎日1回                              |
| `weekly-line-schedule` の実行時刻           | JST 木曜19時台                    | 週末からの勤務予定の LINE 配信                                       |
| Sentry の `weekly-line-schedule`            | `23 10 * * 4`（UTC）              | 上の JST 木曜19時を UTC に直した値（UTC 木曜10時）                   |
| Sentry の `availability-request-reminders`  | `23 15 * * *`（UTC）              | 上の JST 0時を UTC に直した値（UTC 15時）                            |
| Sentry の `notification-retention`          | `23 18 * * *`（UTC）              | 上の JST 3時を UTC に直した値（UTC 18時）                            |
| Sentry の `weather-fetch`                   | `23 1-23/3 * * *`（UTC）          | 上の JST 8時刻を UTC に直した値（UTC 16・19・22・1・4・7・10・13時） |

UTC の時リストは、`scheduler.ts` に登録した JST の実行時刻を UTC に直した値と一致させる。ジョブの実行時刻を変えるときは、Sentry の cron 式も同時に更新する（テストで一致を確認している）。

| 項目                              | 値                |
| --------------------------------- | ----------------- |
| Monitor slug                      | `weather-fetch`   |
| Schedule                          | `23 1-23/3 * * *` |
| Timezone                          | `Etc/UTC`         |
| Check-in margin（開始の許容遅延） | 5分               |
| Max runtime（完了までの制限）     | 5分               |
| Failure issue threshold           | 1回               |
| Recovery threshold                | 1回               |

ジョブは Cron Trigger の予定時刻（`ScheduledController.scheduledTime`）を基準に選び、ジョブ本体にも予定時刻を渡す。実行が遅れても対象は変わらない。スケジュールの変更は、リリース後最初のチェックインで同じ監視に反映される。リリース後は Sentry の `weather-fetch` の次回実行予定が、次の JST 1・4・7・10・13・16・19・22時のいずれかになっていることを確認する。

HTTP 200・304 と、地点未登録・Expires 前による取得不要は `ok`。通信・レスポンス解析・D1 の読み書きの失敗は `error` とする。失敗ログの保存にも失敗した場合も `error` を維持する。開始が届かなければ missed、開始後に完了が届かなければ最大実行時間超過として検知する。

### 週次 LINE 配信の監視

`weekly-line-schedule` の Cron Monitor が確認するのは、準備依頼をキューに1件登録するところまで。対象者の選定と送信はキューの処理で行うため、その失敗は Issue として通知する（タグ `endpoint: line.weekly-schedule`。処理が打ち切られた依頼は後述の「失敗専用キューの通知」）。Issue Alert がこのタグの新規・再発も通知することを確認する。利用者の識別子と例外の本文は含めず、件数だけを付ける。

| `failureKind`        | 内容                                                                   |
| -------------------- | ---------------------------------------------------------------------- |
| `enqueue_failed`     | 準備依頼または送信依頼の登録に失敗した（登録できた件数と残りを付ける） |
| `not_configured`     | アクセストークンが未設定                                               |
| `quota_unavailable`  | 配信枠を確認できず、全員への配信を見送った                             |
| `quota_insufficient` | 残りの配信枠が対象人数より少なく、全員への配信を見送った               |
| `push_failed`        | 1人への送信に失敗した（再送しない）                                    |
| `expired`            | 予定時刻から2時間を過ぎた依頼を処理しなかった                          |
| `invalid_message`    | 依頼の形式が違う                                                       |
| `prepare_failed`     | 準備中の予期しない例外                                                 |
| `send_failed`        | 送信中の予期しない例外                                                 |

### 失敗専用キューの通知

CPU 時間の超過などで完了しなかった依頼は、全キュー共通の `fuyugyo-failed` に移る。Worker は種別ごとに1件のイベントを送り、依頼を破棄する。タグは `endpoint: queue.dead-letter`、`failureKind: dead_letter`、`messageType` で、issue は種別ごとに分かれる。本文や利用者の識別子は含めない。

| `messageType`                  | 影響                                                                             |
| ------------------------------ | -------------------------------------------------------------------------------- |
| `weekly-line-schedule.prepare` | 対象者の選定と送信依頼の登録が完了していない。その週の全員に届かない可能性がある |
| `weekly-line-schedule.send`    | 個別の送信が完了していない。件数分の宛先に届いていない可能性がある               |
| `unknown`                      | 種別がないか未登録の依頼。どの処理の依頼かは通知からは分からない                 |

件数は extra の `messageCount` で、イベントごとの値になる。issue のイベント数は依頼の件数ではないため、件数は対象期間の全イベントの `messageCount` を合計する。

処理先のないキューから依頼を受けた場合は、`endpoint: queue.router`、`failureKind: unknown_queue` で件数（`messageCount`）を通知して破棄する。`wrangler.toml` と定数のキュー名の不一致を確認する。

Issue Alert が `endpoint` の `queue.dead-letter` と `queue.router` の新規・再発も通知することを確認する。

### 通知の削除監視

通知の削除ジョブは `notification-retention` の slug で同じ仕組みの Cron Monitor に記録する。Schedule は `23 18 * * *`（UTC、JST 3:23）、Timezone・Check-in margin・Max runtime・各 threshold は上表と同じ値になる。削除に失敗すると `error` が記録される。

リリース後は、最初の JST 3時台（UTC 18:23）の実行後に Sentry で `notification-retention` が作成され、`in_progress` → `ok` のチェックインと次回実行予定（翌日の JST 3:23）が表示されることを確認する。別の slug で重複作成しない。

管理画面では以下を設定・確認する。

1. リリース後の次の対象時刻（JST の実行時刻）を待ち、Sentry プロジェクトで `weather-fetch` が作成され、上表の設定とチェックインが表示されることを確認する。別の slug で重複作成しない。
2. Issue Alert の条件を `monitor.slug equals weather-fetch` にし、新規・再発の issue で担当者・担当チームへメールを送る。既存の Issue Alert がこの監視も通知する場合は重複させない。
3. 初回の正常実行で `in_progress` → `ok` を確認する。ローカルの DSN が空の場合と自動テストでは送信しない。

### 障害・未実行時の通知確認

本番を停止したり本番 Cron を無効化したりせず、検証用 Worker・Sentry プロジェクトで確認する。検証用 Monitor も契約の枠を消費するため、追加作成前に利用枠を確認する。

- Uptime: 検証用の監視先を失敗する URL にして、連続失敗後の issue とメールを確認する。正常な `/api/health` に戻し、回復も確認する。
- Cron 失敗: 検証用 Worker で天気 API の取得を失敗させ、`error` のチェックイン・issue・メールを確認する。
- Cron 未実行: 監視が一度正常にチェックインした後、検証用 Worker のトリガーを止める。次回予定時刻から5分を過ぎて missed とメールを確認する。
- Cron 中断: 検証環境から開始だけを送り、5分を超えた時点で失敗の issue とメールを確認する。

確認後は検証用設定を戻し、不要な監視を削除する。本番での監視登録・通知先設定・受信確認はリポジトリの変更だけでは完了しない。

参考: [Sentry Cloudflare ラッパー](https://docs.sentry.io/platforms/javascript/guides/cloudflare/install/wrangler/)、[データ収集設定](https://docs.sentry.io/platforms/javascript/guides/cloudflare/configuration/options/#dataCollection)、[Cloudflare の Cron 監視](https://docs.sentry.io/platforms/javascript/guides/cloudflare/crons/)、[Uptime Monitor の設定と通知](https://docs.sentry.io/product/monitors-and-alerts/monitors/uptime-monitoring/)。
