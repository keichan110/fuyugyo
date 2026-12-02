# マニュアル画像の再撮影

リポジトリのルートで、章IDを指定して掲載画像を再生成します。初回は `pnpm exec playwright install chromium` で Chromium を導入してください。

```sh
pnpm exec tsx scripts/manual/capture.ts member/availability
pnpm exec tsx scripts/manual/capture.ts manager/shift-management
```

撮影は `127.0.0.1:5190` で起動します。使用中なら `MANUAL_PORT=5191` のように空きポートを指定できます。章ごとに一時ディレクトリへローカルD1を作り、以下の状態から撮影します。

| 章ID | 開始状態 | 生成する画像 |
| --- | --- | --- |
| `member/getting-started` | 未ログインとログイン済みのMEMBER | ログイン案内、その他メニュー |
| `member/schedule` | 本人に公開済みシフトがあるMEMBER | 全体の予定、個人の予定 |
| `member/availability` | 紐付け済みのMEMBER、翌月表示 | スマホの入口、日別入力、未保存、保存済み、一括設定、未入力日を勤務可にする操作、PCの入口 |
| `member/shifts` | 本人に公開済みシフトがあるMEMBER | シフト表、印刷条件 |
| `member/notifications` | 本人宛ての未読のお知らせがあるMEMBER | ホームの未読、履歴の既読 |
| `manager/users` | 未紐付けのMEMBERがいるMANAGER | ユーザー編集 |
| `manager/roster` | MANAGER | 資格とインストラクターの登録画面 |
| `manager/shift-management` | スキー部門に下書きがあるMANAGER | 枠の編集、公開確認、回答依頼の作成、希望・配置・公開の状況、回答状況 |
| `manager/season-analysis` | 公開済みの配置があるMANAGER | シーズン分析 |

章ID `ロール/章名` の本文は `docs/manual/<ロール>/<章名>.md` にあります。全画像の撮影に成功すると、コマンドは一致する `images/<章名>/` にPNGを書き出します。画面や操作が変わったら撮影処理と本文を見直し、画像と本文の差分を確認してください。

掲載順はMarkdownで管理します。MEMBER向けの章はLINE公式アカウントのリッチメニューから開く導線を基準にして、操作をスマートフォン画像で説明します。PC画像は章末の補足に掲載します。リッチメニューの画像は版管理済みの公開用素材を参照しています。LINEアプリ内のログイン・トークの撮影と、ブラウザの印刷ダイアログの撮影は実機で行う場合に追加します。

## 配布用PDFの出力

リポジトリのルートで対象ロールを指定します。撮影済みの画像を使い、`output/pdf/` にロールごとのPDFを生成します。

```sh
node scripts/manual/export-pdf.ts member
node scripts/manual/export-pdf.ts manager
```

MEMBER向けとMANAGER向けを、それぞれ目次付きのPDF一冊にします。出力時は対象ロールを指定し、そのロールのREADMEを起点に、自分の目次に載っている章だけを印刷用HTMLに組み立てます。章へのリンクはPDF内のリンクに変換し、PlaywrightのChromiumでPDFに出力します。

MEMBER向けの出力では、MEMBER向けの章・画像と、LINEリッチメニューなど明示的に指定した公開用素材だけを読み込みます。MANAGER向けの章・画像・リンクが参照されていた場合は、出力をエラーにします。

GitHubの「Actions」で「Generate Manual PDFs」を選び、「Run workflow」を押すと、選んだブランチから2冊を生成します。実行結果の「Artifacts」から、`fuyugyo-member-manual` または `fuyugyo-manager-manual` をダウンロードできます。PDFはActionsの成果物として保存されます。ダウンロードにはGitHubへのログインが必要です。利用者に案内する際は、対象ロールのPDFを選んでください。

## マニュアルの対象

現行リリースで利用者が操作する機能を、LINE公式アカウントの操作も含めて扱います。初版はMEMBER、MANAGERの順に作成します。ADMIN固有の操作は後続の対象として記録します。

| ロール | 章 | 扱う操作 |
| --- | --- | --- |
| MEMBER | 初めて使う | 招待からの初回ログイン、公式アカウントのリッチメニュー、インストラクター連携の依頼、ログアウト |
| MEMBER | 勤務予定を確認する | ホームの見方、自分と全体の勤務予定、LINEでの確認 |
| MEMBER | シフト表を見る・印刷する | 日付・表示の切り替え、公開シフトの詳細、印刷範囲の選択 |
| MEMBER | シフト希望を出す・変更する | 日別入力、一括設定、メモ、反映と保存 |
| MEMBER | お知らせを確認する | ホームと履歴からの確認、既読操作、LINEでの確認 |
| MANAGER | シフトを作成・公開する | 勤務希望の確認、必要人数と備考、手動割り当てと自動割当、下書きの保存、公開と非公開 |
| MANAGER | シーズン分析を見る | 分析の表示条件と結果の確認 |
| MANAGER | 資格・インストラクターを管理する | 資格マスタとインストラクター情報の登録・更新 |
| MANAGER | ユーザーを管理する | インストラクターとの紐付け・解除、MEMBERアカウントの有効化・無効化 |
| ADMIN（後続） | 招待リンクと権限を管理する | 招待リンクの発行・共有・停止、ユーザーのロール変更 |
| ADMIN（後続） | 管理者設定を変更する | シフト種別、部門ごとの表示・資格要件、天気予報地点 |
