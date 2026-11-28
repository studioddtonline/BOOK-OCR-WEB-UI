# BOOK-OCR-WEB-UI

BOOK-OCR が生成する OCR SQLite データベースを、ブラウザーから検索・閲覧・編集するための Web アプリケーションです。

## 現在の開発段階

現在は仕様策定段階です。初期リリースでは検索・閲覧機能を対象とし、OCR 本文や書誌情報の編集機能は後続フェーズで追加します。実装開始前に仕様を確認・確定します。

## 仕様書

- [要件・基本設計](docs/specification.md)

## 基本方針

- Node.js 上で動作するサーバーサイドレンダリング（SSR）アプリケーション
- React / React Router Framework Mode / TypeScript
- Node.js 標準の `node:sqlite` を使用
- 検索エンジンは [OCR-SEARCH](https://github.com/studioddtonline/OCR-SEARCH) をサーバー側で利用
- OCR データベースおよび認証データベースはブラウザーに直接公開しない
- 日本語ドキュメントを標準とする

## 実装・テスト

実装着手後、依存関係のインストール、ビルド、テストは開発環境で実行します。GitHub Actions では Node.js 24 / 26 の CI を実施する方針です。
