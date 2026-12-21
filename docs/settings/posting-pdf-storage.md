# 掲示用シフト表の PDF 保存先の設定

掲示用シフト表の PDF は Browser Run で生成し、非公開の R2 バケットに保存する。PDF にはスタッフ名が含まれるため、バケットは公開しない。

| 項目                       | 値                 |
| -------------------------- | ------------------ |
| R2 バケット名              | `fuyugyo-postings` |
| R2 バインディング          | `POSTINGS_BUCKET`  |
| Browser Run バインディング | `POSTINGS_BROWSER` |

以下は運用者が実施する。**バケットがないとデプロイに失敗するため、この設定を含むリリースの前に作成する。** Release ワークフローの API トークンに R2 と Browser Run を扱う権限がない場合は追加する。

## 1. バケットを作成する

```bash
pnpm exec wrangler r2 bucket create fuyugyo-postings
```

## 2. 公開アクセスを無効にする

r2.dev の URL を無効にし、カスタムドメインを接続しない。

```bash
pnpm exec wrangler r2 bucket dev-url disable fuyugyo-postings
pnpm exec wrangler r2 bucket dev-url get fuyugyo-postings   # 無効であること
pnpm exec wrangler r2 bucket domain list fuyugyo-postings   # 何も接続されていないこと
```

## 3. 8日で削除するライフサイクルルールを設定する

後続の発行機能が配る7日間有効のリンクより長く保持するため、作成から8日で削除する。

```bash
pnpm exec wrangler r2 bucket lifecycle add fuyugyo-postings expire-postings postings/ --expire-days 8
pnpm exec wrangler r2 bucket lifecycle list fuyugyo-postings
```

## 4. 疎通を確認する

PDF の生成には、このリポジトリのローカル開発・テスト・E2E から本番の Browser Run を呼び出さない。実バインディングでの描画は、設定後に一時的な Worker で一度だけ確認する。実データは使わず、確認後にファイルを削除する。

`tmp/posting-check/index.ts`:

```ts
import { savePostingPdf } from '../../src/features/postings/posting-pdf';
import type { Env } from '../../src/server/types';

export default {
  async fetch(_request: unknown, env: Env): Promise<Response> {
    const key = await savePostingPdf(env, {
      departmentCode: 'ski',
      seasonStartYear: 2000,
      createdDate: '2000-01-01',
      html: '<!doctype html><html lang="ja" data-layout="ready"><meta charset="utf-8"><p>疎通確認</p></html>',
    });
    return new Response(key);
  },
};
```

`tmp/posting-check/wrangler.toml`:

```toml
name = "fuyugyo-posting-check"
main = "index.ts"
compatibility_date = "2024-11-01"
compatibility_flags = ["nodejs_compat"]

[[r2_buckets]]
binding = "POSTINGS_BUCKET"
bucket_name = "fuyugyo-postings"

[browser]
binding = "POSTINGS_BROWSER"
```

```bash
pnpm exec wrangler dev -c tmp/posting-check/wrangler.toml --remote
```

表示された URL を開くとキーが返る。そのキーの PDF を取得し、A4 縦で日本語が正しく表示されることを確認する。

```bash
pnpm exec wrangler r2 object get "fuyugyo-postings/<キー>" --file tmp/posting-check/check.pdf --remote
pnpm exec wrangler r2 object delete "fuyugyo-postings/<キー>" --remote
```

## 5. 公開リンクの署名シークレットを設定する

シフト閲覧画面の「印刷」で発行する公開リンク（`/p/...`）は、Worker のシークレット `POSTINGS_LINK_SECRET` で署名する。**未設定のままだと発行も閲覧も 500 になるため、この機能を含むリリースの前に設定する。**

32バイト以上のランダム値を生成し、表示されるプロンプトに貼り付ける。値はリポジトリやチャットに残さない。

```bash
openssl rand -base64 32
pnpm exec wrangler secret put POSTINGS_LINK_SECRET
```

値を差し替えると、発行済みのリンクはすべて無効になる（意図して全リンクを止めたい場合にも使える）。

公開リンクはパス自体が閲覧の鍵になる。`wrangler.toml` では URL を記録する呼び出しログを無効にしている（`[observability.logs] invocation_logs = false`）。有効に戻さない。
