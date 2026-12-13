# BOOK-OCR-WEB-UI 要件・基本設計

- 文書状態: **実装ベースライン（検索 SPA 拡張）**
- 最終更新: 2026-12-07
- 対象リポジトリ: `studioddtonline/BOOK-OCR-WEB-UI`

## 1. 目的と範囲

BOOK-OCR が生成する OCR SQLite データベースを、Web ブラウザーから検索・閲覧・校正・書誌編集する専用 Web アプリケーションを提供する。

初期実装では、認証、通常検索・日本語検索、OCR 本文の閲覧・編集、レビュー状態の更新、既存書誌情報の閲覧・編集を対象とする。OCR レコードや書誌レコードの新規作成・削除、画像管理、複数 DB 切り替えは初期対象外とする。

### 1.1 初期実装に含める機能

- ログイントークンによるブラウザーログインとログアウト
- 名前付きログイントークンの CLI 発行・一覧・失効
- 通常検索と日本語検索を統合した Boolean 検索
- AND / OR の入れ子グループと NOT を使った検索式ビルダー
- JSON API を利用する検索ページ SPA（検索時にページ遷移・再読み込みを行わない）
- 検索結果一覧、スニペット、レコード詳細・OCR 本文全文表示
- OCR 本文の編集・保存
- `reviewed` 状態の更新（未レビュー / レビュー済み）
- `books` と `pages` の既存書誌情報の閲覧・編集
- 設定ファイルによる DB・検索 index・サーバー設定
- SSR 初期描画と React hydration、検索操作の SPA（JSON API）

### 1.2 初期実装に含めない機能

- OAuth 2.1 Authorization Server / 外部 OAuth クライアント接続
- OCR レコード、書誌レコード、ページ関連付けの新規作成・削除
- OCR 画像の表示・管理
- OCR データベースのスキーマ変更・自動マイグレーション
- 複数 OCR データベースの切り替え UI
- GitHub Pages へのデプロイ
- 書名ラベル（`file_path`）やレビュー状態による検索フィルター UI
- ページ番号・書誌メタデータによる検索フィルター（書誌関連付けの整備後に別途検討）
- 複数利用者ごとのロール・ACL 管理

## 2. 配置・実行環境

- OCR-MCP-SERVER と同じ自宅サーバー上で動作する。
- 公開 URL は `https://ddns.s13e.net/web/`。
- Caddy をリバースプロキシとして使用する。Caddyfile はアプリケーションとは別に運用者が変更する。
- ソースコード・設定ファイル・認証 DB は OCR-MCP-SERVER から分離する。
- Node.js 24 / 26 をサポート対象とし、GitHub Actions で両方を検証する。
- GitHub Pages は使用しない。
- 低リソース環境を前提とし、クライアント側の常駐処理・依存パッケージを抑える。

## 3. 技術構成

| 領域 | 方針 |
|---|---|
| 言語 | TypeScript |
| UI | React 最新安定版 |
| Web フレームワーク | React Router Framework Mode |
| レンダリング | Node.js SSR |
| HTTP | 通常の HTTP リクエスト・レスポンス |
| DB API | Node.js 標準 `node:sqlite` |
| OCR 検索 | OCR-SEARCH の GitHub Release package |
| 認証 | Web UI 専用 SQLite DB + 不透明な Cookie セッション |
| CI | GitHub Actions、Node.js 24 / 26 |
| テスト | Node.js test runner / TypeScript |

React Router Framework Mode の SSR を初期 HTML に使い、検索画面は hydration 後に SPA として動作させる。検索式・検索結果は JSON API で交換し、検索実行・追加読み込みでページ遷移や全体再読み込みを発生させない。検索 API は認証済み同一 origin の POST のみ受け付ける。ブラウザーから SQLite や OCR-SEARCH に直接アクセスさせない。

## 4. データベース接続・検索・編集

### 4.1 OCR データベース

- OCR DB の絶対パスは設定ファイルで指定する。
- 読み書き可能な接続で開く。Web UI は既存 DB のスキーマを変更せず、起動時に必要なテーブル・列・FTS5構成を検証する。
- 接続時に BOOK-OCR の migration を実行しない。Web UI が既存 DB のスキーマ所有者にならない。
- DB の busy timeout は設定可能とし、低リソース環境で長時間同期処理を発生させない。
- 書き込みは短いトランザクションで実行し、FTS5 の同期は既存トリガーに任せる。OCR 本文の変更履歴には Web UI 専用の `web_ocr_edit_history` 補助テーブルを使い、未作成の場合は Web UI が作成する。MCP 所有の `mcp_ocr_edit_history` には触れない。

主な既存テーブルは次のとおり。

| テーブル | 主な列 | Web UI での用途 |
|---|---|---|
| `source_images` | `id`, `file_path`, `file_name`, `ocr_text`, `reviewed` | OCR 本文・レビュー状態の閲覧と編集 |
| `books` | `id`, `title`, `title_yomi`, `author`, `author_yomi`, `publisher`, `pub_year`, `volume`, `memo` | 書誌情報の閲覧と編集 |
| `pages` | `id`, `source_image_id`, `book_id`, `page_no`, `note` | 画像レコードと書誌情報の関連・ページ情報 |

`source_images.file_path` は実ファイルパスではなく、人間向けの書名・資料名ラベルである。`file_name` は取り込み元の画像ファイル名。

### 4.2 レビュー状態

- `reviewed = 0` のみ未レビュー。
- 0 以外はレビュー済みとして扱う。NULL が存在する DB でも未レビューと誤認しない。
- OCR 本文の保存時にレビュー状態を暗黙に変更しない。利用者が明示的にレビュー状態を選択する。
- Web UI は人間による明示的な校正操作であるため、レビュー済み本文の再編集も許可する。MCP の自動書き込みツールが `reviewed != 0` を保護する規則とは意図的に異なる。Web UI による本文変更は `web_ocr_edit_history` に旧本文・新本文・変更時刻・UTF-8 byte 数を記録する。

### 4.3 検索エンジン

- OCR-SEARCH を Node.js サーバー内で利用する。
- 通常検索と日本語検索を同時に実行する。
- 日本語検索用インデックスは OCR DB とは別ファイルであり、OCR-SEARCH Builder で明示的に構築・再構築する。
- Web UI の検索要求で日本語インデックスを自動再構築しない。
- 日本語検索は必須とする。設定で無効、index/SQLite 拡張のパス未設定、index/Worker の初期化失敗、稼働中の Worker 障害などで利用不能の場合は検索を実行せず、画面に状態と理由を表示する。通常検索のみへのフォールバックは禁止する。
- 日本語 Worker はプロセス内で原則1つとし、両方の絶対パスが設定されている場合は `required: true` で初期化する。パス未設定や初期化失敗でも Web UI の起動・ログイン・SSR は可能とし、検索要求だけを拒否する。設定値の既定は `enabled: true` とするが、index/拡張のパスが未設定でも設定読込時にプロセスを停止させず、検索不能状態として画面に表示する。
- ホーム画面 loader は Worker の ready を待たない。初期状態を「初期化中」として即時表示し、認証済み status API をポーリングして ready / recovering / unavailable を反映する。検索 API は初期化中なら Worker の ready を待ち、ready 以外の状態では 503 を返す。
- Worker の pending 上限は小さな既定値（初期値4）とし、低リソース環境を優先する。

### 4.4 検索結果・詳細表示

各結果にレコード ID、書名ラベル、ファイル名、レビュー状態、スニペットを表示する。詳細ページでは最新の OCR DB から本文とメタデータを取得する。検索インデックスの古いスナップショットを表示データの正本にしない。

通常検索と日本語検索は OCR-SEARCH の統合 API で実行する。検索条件の Boolean 評価と結果の並び順は検索エンジンに委ね、Web UI は返却された順序を変更せず単一の結果一覧として表示する。検索要求では `includeTotalCount: true` を指定し、offset pagination による表示範囲とは独立した全ヒット数を取得する。総ヒット数は検索条件に一致する全件数であり、現在読み込んだ件数とは区別して表示する。

#### Boolean 検索式ビルダー

- 検索式は OCR-SEARCH の `QueryNode` AST として構築し、検索文字列を独自に Boolean 解析しない。
- AND / OR グループは入れ子にできる。グループ内の子条件は同じ演算子で結合し、異なる優先順位が必要な場合は入れ子グループで明示する。
- NOT は単項演算子として検索語または条件グループに適用する。したがって `A AND NOT B` は AND グループ内の B を NOT で包んで表現する。NOT だけの検索式は受け付けない。
- AST 制約は OCR-SEARCH の定数を唯一の基準とする。最大深さ 8、最大ノード数 32、AND / OR の子ノード数 2〜16、検索語は最大 500 Unicode コードポイント。
- UI は編集中の一時的な1子グループを許容するが、AST 生成時には1子グループを子ノードへ畳み込む。したがって実際の AST ノード数・深さを走査して上限判定し、独自の固定グループ数上限は設けない。
- ノード数は検索語・AND / OR グループ・NOT をそれぞれ1ノードとして数える。上限を超える追加操作は無効化し、検索実行前にもサーバー側で OCR-SEARCH の AST バリデーションを行う。
- 検索 API は `POST /web/api/search` で AST・offset・limit を JSON 送信する。検索結果は JSON で返し、offset pagination で追加読み込みする。検索中の古い要求は abort し、遅れて到着した古い応答は画面へ反映しない。
- 現在の検索式は URL の `q` パラメーターに JSON として保持し、再読み込み後も検索式を復元して検索を再実行できる。従来の単純な `?q=検索語` も互換入力として受け付ける。
- 検索結果の順位は OCR-SEARCH が返す relevance order を維持する。Web UI 側で再ソートしない。

### 4.5 OCR・書誌データの編集

- OCR 本文は `source_images.id` をキーに更新する。新しい本文は 20,000 UTF-16 code units / 64 KiB UTF-8 bytes 以下とする。本文が実際に変わる場合だけ共有履歴へ記録する。
- レビュー状態は同じ詳細フォームから明示的に更新できる。
- 書誌情報は `books` の既存レコードを編集する。
- `pages` は既存行の `book_id`、`page_no`、`note` を編集する。初期 UI では既存の関連付けを変更できるが、新規行の作成・削除は行わない。
- 更新前に対象行の存在を確認し、入力値を検証する。
- 更新はトランザクションで実施し、更新件数が想定と異なる場合は成功扱いにしない。
- OCR 本文の更新に伴う `images_fts` 同期は既存の `source_images_au` トリガーに任せる。Web UI から FTS shadow table やトリガーを直接操作しない。
- 日本語検索インデックスは OCR 本文の変更を自動追随しないため、保存後に「日本語検索 index は再構築まで古い可能性がある」と表示する。通常検索は FTS トリガーにより更新される。

## 5. 認証・認可

### 5.1 認証方式

Web UI は OAuth 認可サーバーではない。外部 OAuth クライアント接続は初期要件に含めない。ブラウザー用ログイントークンと Cookie セッションで認証する。

- Web UI 専用の認証 SQLite DB を使用する。MCP の OAuth DB・静的トークン DB は共有しない。
- MCP の名前付きログイントークン運用（`purpose=login`）を参考にする。
- 複数の名前付きトークンを発行でき、個別に一覧・失効できる。
- トークンは暗号学的乱数から生成し、DB には SHA-256 ハッシュのみ保存する。発行時だけ平文を表示する。
- 名前は英数字・ピリオド・アンダースコア・ハイフンの範囲で一意（有効なトークン間）とする。失効後は同じ名前を再利用してローテーションできる。
- 有効期限は任意指定できる。未指定時は期限なし。
- トークン発行・一覧・失効はサーバー側 CLI のみで行う。Web UI から認証トークンを管理しない。
- トークン文字列は URL、Cookie、ログ、エラーメッセージに出さない。

### 5.2 Cookie セッション

- ログイン成功時に独立した高エントロピーの不透明なセッション ID を発行する。
- Cookie にはセッション ID を格納し、DB にはその SHA-256 ハッシュのみを保存する。
- Cookie 属性は `HttpOnly; Secure; SameSite=Lax; Path=/web/`。有効期限は設定値（初期値12時間）。
- ログアウト時はサーバー側セッションを失効させ、Cookie を削除する。
- トークン失効後に既存セッションをどう扱うかは、初期実装ではログイン済みセッションの期限まで有効とする。必要なら将来、トークン失効と関連セッションを連動させる。
- Cookie Path、アプリケーション basename、Caddy の公開パスを一致させる。

### 5.3 権限

認証済み利用者は初期状態で OCR・書誌データの読み書き権限を持つ。全利用者共通の単一ロールとし、読み取り専用ロールや利用者別 ACL は設けない。認証（誰が利用できるか）と認可（何を操作できるか）は別モジュールにし、将来の権限分割を妨げない。

### 5.4 CSRF・ログイン保護

- 状態を変更する全 POST action で Origin を検証し、公開 origin と一致しない要求を拒否する。
- SameSite=Lax Cookie と Origin 検証を併用する。
- ログイン失敗をレート制限し、トークンの存在確認を外部に漏らさない。
- ログイン応答は成功・失敗の差からトークン有無を推測しにくい形にする。
- Cookie は HTTPS 前提。HTTP の本番運用を許可しない。

## 6. 設定・運用

設定ファイルで次を指定する。

- bind host / port / public base URL
- OCR DB path / SQLite busy timeout
- Web UI auth DB path
- Japanese search enabled / index path / extension path / busy timeout / pending limit
- 検索の既定件数・最大件数・snippet 長
- セッション有効期間
- 必要な Cookie / proxy 設定

設定ファイルは Git 管理外とし、サンプル設定を同梱する。秘密値は環境変数またはファイル権限で保護する。DB・token・session・index の各パスをブラウザーへ返さない。

## 7. セキュリティ・整合性

- OCR DB、認証 DB、日本語検索 index をブラウザーへ直接公開しない。
- 認証 DB と OCR DB を分離する。
- 認証 DB ディレクトリは `0700`、DB ファイルは `0600` を基本とする。
- DB ファイル、設定、秘密情報を Git にコミットしない。
- SQL はすべて prepared statement を使い、テーブル・列名をユーザー入力から組み立てない。
- エラー応答にローカルパス、トークン、内部スタックトレースを含めない。
- ログにトークン、Cookie、セッション ID、OCR 本文を不用意に出力しない。
- OCR DB のバックアップは既存運用に委ね、Web UI は core schema migration や自動バックアップを行わない。共有 OCR 編集履歴の互換列追加のみ、MCP と同じ形式で行う。
- 書き込み時の競合・busy timeout は利用者に安全なエラーとして表示し、強制的に上書きしない。

## 8. テスト・CI

- Node.js test runner を使い、ユニット・統合テストを整備する。
- TokenStore: ハッシュ保存、用途分離、複数発行、一覧、失効、期限、名前再利用、ファイル権限。
- SessionStore: ハッシュ保存、期限、失効、Cookie 属性、ログアウト。
- 認証: 不正トークン、失効トークン、レート制限、Origin 検証。
- DB: スキーマ不一致、読み書き、FTS trigger による同期、トランザクション失敗。
- OCR-SEARCH: 通常・日本語統合検索、`required: true`、index/拡張パス未設定、設定無効、index 初期化失敗、Worker starting / ready / recovering / unavailable、Worker 稼働中障害、標準検索のみへのフォールバック禁止、重複排除
- 日本語検索状態 API: 未認証時の拒否、初期化中から ready への遷移、recovering / unavailable の表示状態
- 検索 API: 日本語検索利用不能時の 503 と安定したエラーコード、DB busy の 503 と日本語検索不能の区別、利用不能時に検索エンジンを呼び出さないこと
- Boolean 検索式: AST 変換、入れ子 AND / OR、NOT、1子グループの畳み込み、ノード数・深さ・子数・検索語長の上限。
- 編集: 入力検証、行不存在、競合、レビュー状態、書誌・pages 更新。
- GitHub Actions で Node.js 24 / 26 の型検査・ビルド・テストを行う。
- CI はテスト用 SQLite DB を使い、実際の蔵書 DB を含めない。

## 9. 初期実装の受け入れ条件

1. 未認証では検索・詳細・更新のいずれにもアクセスできない。
2. CLI で名前付きログイントークンを複数発行・一覧・個別失効できる。
3. トークンとセッションの平文が DB に保存されない。
4. ブラウザーでログインすると HttpOnly Cookie セッションになり、ログアウトで失効する。
5. 日本語検索が ready の場合だけ通常検索と統合して実行される。初期化中は状態を表示し、検索要求は初期化完了を待つ。設定無効・パス未設定・index/Worker 初期化失敗・Worker 障害時は検索を拒否し、理由を画面に表示して通常検索のみへのフォールバックを行わない。
6. ホーム画面 loader は日本語 Worker の ready を待たずに応答する。初期化中・復旧中・利用不能の各状態が画面に反映される。
7. DB busy の 503 は日本語検索不能の表示に誤分類されず、日本語検索固有の 503 は安定したエラーコードで識別できる。
8. OCR 本文・レビュー状態・既存書誌情報を編集でき、既存 DB の schema/trigger 契約を壊さない。
9. 日本語 index の古さを利用者に明示する。
10. 検索式を編集・実行・追加読み込みしても検索ページの全体再読み込みが発生しない。
11. AST 上限は OCR-SEARCH の定数から導出され、上限超過する編集操作が UI で抑止される。
12. URL の検索式を再読み込み後に復元して再検索できる。
13. Node.js 24 / 26 の CI が通る。

## 10. 実装上の注意

- React Router の loader/action はそれぞれ独立して呼ばれ得るため、各保護 loader/action 自身で認証・認可を検証する。親 route loader のみで保護したとみなさない。
- DB 接続・検索 Worker はプロセス単位で管理し、リクエストごとに Worker を起動しない。
- 日本語検索の pending queue は低い上限を使い、過剰な並列化をしない。
- React Router の server-only module に SQLite、TokenStore、SessionStore、OCR-SEARCH を閉じ込める。
- Caddy の `/web/` prefix をアプリ basename と Cookie Path で一貫させる。

## 11. 今後の拡張候補

- OCR 画像の表示
- OCR レコード・書誌レコードの新規作成・削除
- トークン失効時の関連セッション一括失効
- 利用者・権限ロールの細分化
- MCP と共有可能な認証・OAuth コアの独立 package 化（初期実装では共有・結合しない）
- Boolean 検索式ビルダーから `term.match: "phrase"` を指定する UI（OCR-SEARCH は順序付き日本語 phrase 検索をサポートするが、現行ビルダーには指定 UI がない）
- OCR-SEARCH の request-scoped diagnostics（`summary` / `detail`）の運用者向け UI/API 連携。現行 Web API は diagnostics execution option を渡しておらず、`detail` は SQL template を含むため運用者限定の認可・表示方針を別途定義する
