# BOOK-OCR-WEB-UI

BOOK-OCR が生成する OCR SQLite データベースを、ブラウザーから検索・閲覧・校正・書誌編集するための SSR Web アプリケーションです。

## 技術構成

- Node.js 24 / 26、TypeScript
- React / React Router Framework Mode（SSR）
- Node.js 標準の `node:sqlite`
- [OCR-SEARCH](https://github.com/studioddtonline/OCR-SEARCH) をサーバー側で利用
- 認証 DB は OCR DB と分離し、Web UI 専用とする

## ドキュメント

- [要件・基本設計](docs/specification.md)

## 開発

開発時は `npm ci` の後、`npm run dev` を使用します。本番ビルド・起動、ログイントークンの発行・一覧・失効は package scripts を参照してください。OCR DB・認証 DB・日本語検索インデックスのパスや Cookie 設定などは、Git 管理外の設定ファイルで指定します。

依存関係のインストール、ビルド、テストは開発環境で実行してください。GitHub Actions では Node.js 24 / 26 の CI を実施します。
