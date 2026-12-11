# 運用・セットアップ

## 1. 前提

- Node.js 24 または 26
- Caddy から `127.0.0.1:3100` へ reverse proxy
- OCR DB は BOOK-OCR が管理する既存 SQLite DB
- 認証 DB と日本語検索 index は OCR DB と別ファイル

## 2. 初回導入

リポジトリを配置してから、依存関係を初回導入します。`.npmrc` の `allow-remote=root` は `package.json` に直接指定した OCR-SEARCH の GitHub Release tarball だけを許可します。npm 12 の既定値 `none` に対する最小範囲の許可です。`all` に広げないでください。

```sh
npm install
cp config/config.example.json config/config.json
```

`config/config.json` を編集します。

- `database.path`: BOOK-OCR の SQLite DB の絶対パス
- `auth.databasePath`: Web UI 専用の認証 DB の絶対パス
- `server.publicBaseUrl`: 本番は `https://ddns.s13e.net/web/`
- `server.cookieSecure`: 本番は `true`
- `japaneseSearch.enabled`: 必須機能のため `true`（既定値）。日本語検索 index と SQLite 拡張のパスも設定する

認証 DB は初回起動または token CLI 実行時に作成されます。認証 DB のディレクトリは `0700`、DB ファイルは `0600` に設定されます。

## 3. ログイントークン

初回は開発コマンドでトークンを発行できます。

```sh
npm run token:dev -- create --name owner
npm run token:dev -- list
npm run token:dev -- revoke --name owner
```

トークン文字列は作成時に一度だけ表示されます。安全なパスワードマネージャー等に保存してください。DB にはハッシュだけが保存されます。失効した名前は再利用して新しいトークンを発行できます。

本番ビルド後は `npm run token -- ...` を使用します。

## 4. ビルド・起動

初回 `npm install` 後に生成された `package-lock.json` はリポジトリに保持し、以後のクリーンインストールでは `npm ci` を使用します。

```sh
npm run typecheck
npm test
npm run build
npm start
```

本番サーバーは独自の Express アダプターで `server.host`（既定 `127.0.0.1`）と `server.port`（既定 `3100`）で待ち受けます。Caddy からの loopback 接続だけを信頼プロキシとして扱い、`X-Forwarded-Proto` / `X-Forwarded-Host` を用いて外部 HTTPS origin を復元します。アプリを別のリバースプロキシ配下に置く場合は、信頼するプロキシ範囲を見直してください。`WEB_UI_CONFIG_PATH` を指定すると、既定の `config/config.json` 以外の設定ファイルを使用できます。

## 5. Caddy reverse proxy

アプリケーションの basename は `/web`、正規 URL は `/web/` です。Caddy は `/web` と `/web/*` の両方を Node.js サーバーへ転送し、URI prefix を削除・書き換えしないでください。`handle_path` は prefix を削除するため使用しません。また、Caddy 側で `/web` を `/web/` にリダイレクトしないでください。アプリの index route が末尾スラッシュを正規化し、クエリ文字列を保持します。

```caddyfile
ddns.s13e.net {
    @web path /web /web/*
    handle @web {
        reverse_proxy 127.0.0.1:3100
    }
    handle {
        reverse_proxy 127.0.0.1:3001
    }
}
```

既存サイトの Caddyfile に組み込む場合は、同じ matcher と `handle` ブロックを既存サイトブロック内に追加します。既存の TLS・他パスの設定は維持してください。

## 6. ローカル開発

React Router dev server は通常 `127.0.0.1:5173` を使用します。ローカル HTTP で Cookie を利用するため、開発用 `config/config.json` では次のように設定します。

```json
{
  "server": {
    "host": "127.0.0.1",
    "port": 3100,
    "publicBaseUrl": "http://127.0.0.1:5173/web/",
    "cookieSecure": false
  }
}
```

これは開発専用です。本番では HTTPS URL と `cookieSecure: true` に戻します。

## 7. 日本語検索 index

日本語検索は必須機能です。OCR-SEARCH の native extension と index を準備してから本番運用してください。未設定・初期化失敗時も Web UI のログインや画面表示は可能ですが、検索要求は 503 で拒否され、通常検索だけにはフォールバックしません。OCR-SEARCH のリポジトリにある導入手順・ライセンス表記を確認してください。

```sh
bash node_modules/ocr-search/scripts/install-sqlite-vaporetto.sh native/sqlite-vaporetto
node node_modules/ocr-search/scripts/check-sqlite-vaporetto.mjs --extension=native/sqlite-vaporetto/libsqlite_vaporetto.so
node node_modules/ocr-search/scripts/build-japanese-index.mjs \
  --database=/absolute/path/to/book-ocr.sqlite \
  --index=/absolute/path/to/ocr-japanese-search.sqlite \
  --extension=/absolute/path/to/native/sqlite-vaporetto/libsqlite_vaporetto.so
```

構築後、`config/config.json` の `japaneseSearch.indexPath` と `extensionPath` に絶対パスを設定し、`enabled` は `true` のまま Web UI を再起動します。設定例のパスは必ず実際の配置先へ置き換えてください。

OCR 本文を編集しても日本語検索 index は自動更新されません。OCR-SEARCH Builder で再構築し、Web UI プロセスを再起動してください。通常検索は OCR DB の既存 FTS trigger により更新されます。

## 8. データ保護

- OCR DB のバックアップ・復元は既存 BOOK-OCR の運用手順に従います。OCR 本文の編集履歴は Web UI 専用の `web_ocr_edit_history` に保存されるため、このテーブルも含めてバックアップしてください。MCP 所有の `mcp_ocr_edit_history` とは別です。
- Web UI は OCR DB の migration を実行しません。
- 認証 DB は OCR DB と別にバックアップしてください。認証 DB を失うと既存ログイントークンとセッションは使えなくなり、CLI でトークンを再発行する必要があります。
- `config/config.json`、認証 DB、OCR DB、日本語検索 index は Git にコミットしないでください。
