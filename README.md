# BOOK-OCR-WEB-UI

BOOK-OCR が生成する OCR SQLite データベースを、ブラウザーから検索・閲覧・校正・書誌編集する SSR Web アプリケーションです。

## 技術構成

- Node.js 24 / 26、TypeScript
- React / React Router Framework Mode（SSR）
- Node.js 標準の `node:sqlite`
- [OCR-SEARCH](https://github.com/studioddtonline/OCR-SEARCH) をサーバー側で利用
- 認証 DB は OCR DB と分離し、Web UI 専用とする

## ドキュメント

- [要件・基本設計](docs/specification.md)
- [運用・セットアップ](docs/operations.md)

## 初回セットアップ

1. リポジトリの `.npmrc` は `allow-remote=root` を設定し、`package.json` に直接宣言した OCR-SEARCH の GitHub Release tarball だけを許可します。これにより npm 12 の既定 `allow-remote=none` でも `npm install` できます。`all` には変更しないでください。\n2. `npm install` で依存関係を導入し、lockfile を生成します。
2. `config/config.example.json` を `config/config.json` にコピーし、OCR DB・日本語検索 index・SQLite 拡張の絶対パスを設定します。日本語検索は必須で、index / 拡張が利用できない間は検索要求が拒否されます（通常検索だけへのフォールバックはありません）。開発時は `publicBaseUrl` を `http://127.0.0.1:5173/web/`、`cookieSecure` を `false` にします。本番では HTTPS URL と `true` に戻します。
3. `npm run token:dev -- create --name owner` でログイントークンを発行します。
4. `npm run dev` で開発サーバーを起動します。

lockfile を生成した後の通常のクリーンインストールでは `npm ci` を使用できます。本番では `npm run build` の後に `npm start` を使用します。

トークンの一覧・失効は `npm run token:dev -- list`、`npm run token:dev -- revoke --name owner` です。発行時に表示されるトークンは一度しか表示されません。

## 運用上の注意

OCR DB・認証 DB・日本語検索インデックスのパスは Git 管理外の設定ファイルで指定します。認証 DB は OCR DB と分離されます。OCR DB の schema migration は実行しません。

依存関係のインストール、ビルド、テストは開発環境で実行してください。GitHub Actions では Node.js 24 / 26 の CI を実施します。
