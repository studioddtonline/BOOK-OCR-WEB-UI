# 検索機能の設計方針

- 文書状態: **設計方針・検討中（詳細実装仕様の前段階）**
- 作成日: 2026-12-01
- 対象リポジトリ: `studioddtonline/BOOK-OCR-WEB-UI`
- 関連リポジトリ: `studioddtonline/OCR-SEARCH`

この文書は、Boolean 検索を中心とする今後の検索機能拡張について、現時点で合意した方向性と未決事項を記録する。実装手順、確定 API schema、DB/SQL の詳細を定義する文書ではない。既存の実装ベースライン（`docs/specification.md`）を直ちに変更するものでもない。

## 1. 背景と目的

現在の検索機能を、単一キーワード検索から条件を段階的に追加できる検索へ拡張する。

想定する検索の流れ:

1. キーワード1で検索する。
2. キーワード2を AND 条件として追加し、結果を絞る。
3. キーワード3を NOT 条件として追加し、該当結果を除外する。
4. ラベル名・書籍名・ページ番号などの属性条件を追加して、さらに絞り込む。

最優先は AND / OR / NOT を組み合わせる Boolean 検索である。属性フィルター、スコアリング、ページネーション等は関連する後続課題として扱う。

## 2. UI と通信方式の方向性

### 2.1 非同期 UI

今後の検索 UI は、検索条件や検索結果を JSON でやり取りし、検索操作によるページ遷移・ページ全体の再読み込みを発生させない構成を目指す。

- React UI が検索条件を状態として保持する。
- 検索要求は JSON として Web UI のサーバー API に送る。
- サーバーは OCR-SEARCH を呼び出し、結果を JSON で返す。
- UI は結果表示領域を更新する。
- 検索中・失敗・キャンセル等の状態を UI で扱う。
- 連続検索で古いレスポンスが新しい結果を上書きしないようにする。
- ブラウザーから SQLite や OCR-SEARCH に直接アクセスさせない。

これは現行の SSR / 通常フォーム中心の実装ベースラインからの設計変更を伴う。React Router の利用形態、hydration、SSR とクライアント側状態の境界、既存画面との共存・移行方法は詳細設計で決める。

### 2.2 API の方向性

検索 API は POST + JSON を基本候補とする。検索条件を URL query string に押し込まず、複雑な Boolean 条件を構造化データとして送信する。

候補パスは `POST /web/api/search`。これは仮案であり、既存 route 構成・認証・CSRF/Origin 検証との整合を確認して確定する。

検索レスポンスは少なくとも検索結果配列を含む。診断情報は任意の追加領域として分離し、通常の結果表示ロジックが診断情報に依存しないようにする。

## 3. Boolean 検索

### 3.1 優先順位と論理

- AND / OR / NOT をサポートする。
- NOT は単項演算子として、必ず別の条件またはグループを否定する。
- AND / OR は複数の子条件を結合する。
- グループ化をサポートする。
- 論理的な優先順位は一般的な Boolean 検索に合わせて NOT、AND、OR の順とする。
- UI が AST を送る場合、優先順位・括弧の意味は AST の入れ子で表現する。

例:

```text
猫 AND 犬
猫 OR 犬
猫 AND NOT 野良
(猫 OR 犬) AND NOT 野良
```

NOT だけの検索、空の条件、不完全な演算子、構造上不正な式は拒否する。UI での事前検証に加え、サーバーおよび OCR-SEARCH 側でも検証する。

### 3.2 OCR-SEARCH との関係

OCR-SEARCH v0.5.0 には `term`、`and`、`or`、`not` を表す QueryNode / AST の仕組みが存在する。既存の型・検証・実行能力を確認して再利用し、既存機能を重複実装しない。

現在の検索式文字列パーサーは、ユーザー向けの AND / OR / NOT 表記を解析するものではない。今回の JSON ベース UI では、初期段階から検索式文字列パーサーを必須とはしない。将来、検索式を直接入力する UI を追加する場合は、構文解析を OCR-SEARCH 側に置く。

通常検索と日本語検索のどちらでも、AND / OR / NOT の論理的な意味を一致させる。各 term の検索方式・照合処理は OCR-SEARCH の責務とし、UI に検索方式固有の処理を持ち込まない。

## 4. 検索語・フレーズ検索

### 4.1 空白を含む検索語

引用符で囲まれた空白を含むキーワード（例: `"猫 犬"`、全角空白を含む `"猫　犬"`）を扱えるようにする。

- UI は入力文字列を勝手に分割したり、引用符を取り除いたりしない。
- 引用符の構文解釈、エスケープ、フレーズとしての意味付けは OCR-SEARCH 側の責務とする。
- 日本語の形態素解析は OCR-SEARCH 内部で行う。形態素解析によってフレーズを単なる AND 条件へ変換してはならない。
- Boolean 演算とフレーズ条件を組み合わせられるようにする。

### 4.2 AST 表現の候補

JSON AST では、通常 term と phrase term を区別する明示的な match 種別を持たせる案がある。例えば `match: "phrase"`。ただし既存 QueryNode との互換性、既定値、phrase の実行意味を確認してから確定する。

引用符付き文字列を OCR-SEARCH が解析する方式と、UI が構造化 AST の phrase node を直接送る方式は、同じ検索意味を共有させる。どちらを API の正式な入口とするかは詳細設計で決める。

### 4.3 フレーズ一致の意味（設計方針）

フレーズは、**語順を維持した隣接一致**とする。検索語間の Unicode whitespace（半角・全角空白、タブ、改行等）および Unicode punctuation は区切りとして正規化してよいが、区切り以外の文字・語を飛び越えてはならない。

例:

| OCR 本文 | 検索 `"猫 犬"` |
|---|---|
| `猫 犬` | 一致 |
| `猫、犬` | 一致 |
| `猫。犬` | 一致 |
| `猫\n犬` | 一致 |
| `猫と犬` | 不一致（「と」を飛び越えない） |
| `犬と猫` | 不一致（語順が異なる） |

これは単語の出現を単に AND 結合する検索ではなく、順序と隣接性を持つ一つの phrase 条件である。助詞などの文字・語を無視する「近接検索」にはしない。句読点・空白以外の記号を区切りとして扱うかは、実データを使った検証で必要性を確認する。

**Web UI の運用要件:** BOOK-OCR-WEB-UI は日本語検索を必須依存とする。日本語 index／extension／Worker が利用できない場合、standard-only に縮退して検索を継続してはならず、検索サービス全体を利用不可にする。起動時に必須条件を検証し、稼働中に利用不能となった場合も API と UI で状態を示す。利用者が必要とするのは利用不能状態を把握できることであり、standard-only の代替検索を提供する必要はない。

この要件により、phrase semantics の一致集合を standard-only 経路と揃える必要はない。OCR-SEARCH の日本語検索 optional／fallback という package 仕様は維持し、Web UI consumer が日本語検索を必須設定として扱う。

### 4.4 実装上の制約と検証ゲート

現行 OCR-SEARCH v0.5.0 には phrase node / quote parser はない。現在の AST は `term`、`and`、`or`、`not` であり、文字列 query は単一 term として扱われる。したがって、`match: "phrase"` を追加するだけでは実装完了にならない。

現行の検索方式には次の差がある。

- 標準 index は trigram FTS5 による文字列検索。
- 日本語 index は Vaporetto で事前分かち書きした token を FTS5 に格納する。
- 日本語検索の query token は現行仕様で OR 結合される。これは phrase の順序・隣接性を保証しない。
- OCR-SEARCH package の一般仕様では日本語 index は optional であり、未設定・初期化失敗時は standard-only に fallback する。BOOK-OCR-WEB-UI は後述の必須モードを利用し、この fallback を許可しない。

そのため、OCR-SEARCH 側では日本語 index／Vaporetto tokenizer が利用可能な経路だけを対象に phrase の実現性を検証する。

1. phrase の canonical normalization（query / OCR 本文双方）を定義し、Unicode whitespace・句読点の扱いをテスト可能にする。
2. Vaporetto token sequence を利用し、語順・隣接性を保つ検索 predicate を実現できるか検証する。
3. OCR 改行、全角空白、句読点、助詞、活用語、複合語、OCR 誤認識を含む fixture を作成する。
4. 既存 term 検索の semantics と結果順（現在の unified API は `id ASC`）を変更しない回帰テストを追加する。
5. required mode で日本語検索の初期化・稼働状態を consumer が判定できるよう、OCR-SEARCH の readiness/status API を設計する。

feasibility spike の結果が出るまでは、AST の正式な追加フィールド、quote parser の構文、phrase の内部 SQL を確定しない。standard-only 経路で phrase semantics を実現する検証は不要とする。

引用符構文については ASCII double quote を初期候補とする。全角引用符、エスケープ、空フレーズ、不正な引用符の扱いは parser の仕様として別途定義する。UI は引用符を除去せず、文字列構文を採用する場合の解析は OCR-SEARCH に一元化する。

### 4.5 現行 OCR-SEARCH ソース確認結果（2026-12-01）

現行 `main` の公開ソースを確認した範囲では、次の実装になっている。

- `QueryNode` は `term` / `and` / `or` / `not` のみ。phrase node は存在しない。
- `parseSearchQuery(string)` は trim 後の文字列全体を単一 `term` として扱う。引用符構文の parser ではない。
- `compileQuery()` は各 term について標準検索 predicate を生成し、日本語 token が渡された場合は日本語 FTS rowid predicate と OR 結合する。
- 標準検索は 1〜2 Unicode code points で `instr()`、それ以上で trigram FTS5 phrase predicate を使う。
- 日本語 Worker は Vaporetto で query を token 化し、文字・数字を含まない token を検索 token から除外する。現在の統合検索では各 token を OR 結合する。
- 日本語 Worker は Japanese index が設定された場合にのみ初期化される。Japanese index を使わない standard-only 経路では Vaporetto tokenizer は利用されない。

したがって、既存の term predicate に quote を渡すだけでは、語順・隣接性・句読点正規化を含む phrase semantics を実現できない。日本語 Worker の token list を単純に OR する方式も phrase semantics にはならない。phrase 専用の AST 表現、token sequence、SQL predicate の設計が必要である。

BOOK-OCR-WEB-UI は日本語検索を必須とするため、standard-only 経路で同じ phrase semantics を実現する必要はない。日本語検索が利用できない場合は検索サービス全体を利用不可とし、その状態を UI/API から把握可能にする。

### 4.9 追加ソース調査で判明した制約

現行 OCR-SEARCH の実装とテストをさらに確認した。

- 日本語 index は schema v2 の contentless FTS5、tokenizer は unicode61。index builder は OCR 本文を Vaporetto で分割し、文字または数字を含む token を空白連結して格納する。
- 現行 Worker は query も Vaporetto で分割し、同じ searchable-token filter を適用する。
- query-compiler.ts は現状、token を OR で連結するため、語順・隣接性を満たす phrase semantics ではない。
- 句読点だけの独立 token は filter で落ちる。一方、文字・数字と句読点が同一 token に含まれる場合は token 全体を保持する。最終的な FTS5 token 列は unicode61 の tokenizer に依存するため、句読点正規化を Vaporetto output だけから推定しない。
- FTS5 phrase query は index 側の unicode61 token sequence に対して評価される。query 側で各 Vaporetto token を個別に quote して空白連結する案は有力だが、punctuation / full-width punctuation / whitespace / emoji を含む fixture で index token sequence と照合する必要がある。
- 既存 Worker lifecycle は starting / ready / idle / terminating / backoff / dead / closed を内部管理し、startup retry は bounded。startup-error は terminal として扱われ、自動 restart loop に入らない。ready() は ready 待機と bounded recovery demand を提供する。
- したがって consumer status は repository 内部 lifecycle をそのまま公開せず、starting / ready / recovering / unavailable / closed に写像する。特に idle は demand がなく Worker が停止している場合もあるため、単純に unavailable と同一視しない。次の ready() が起動 demand を作る既存設計との整合を取る。
- 現行 OcrSearch は constructor で日本語 index attach／Worker 作成に失敗しても optional mode として標準検索を維持する。また search() は日本語 tokenization が失敗すると日本語条件を外して標準検索へ進む。required mode はこの両方を制御する facade 層の変更が必要。

### 4.8 phrase 検索の実装候補（ソース調査に基づく）

OCR-SEARCH の index builder と日本語 Worker を追加確認した結果、現行 index は OCR 本文を Vaporetto で分かち書きし、検索可能 token（文字・数字を含む token）を空白区切りで contentless FTS5 に格納している。検索時も Vaporetto token 化した token list を Worker から返し、現行実装ではそれらを OR 結合している。

この構造なら、phrase の初期実装候補は次のとおり。

1. QueryNode の term に match: "phrase" を追加する。既存の term は従来どおり通常検索とし、既定 semantics を変えない。
2. phrase term の value 全体を Vaporetto で token 化し、検索可能 token の順序を維持する。
3. token が複数ある場合、token を順番に並べた FTS5 phrase query（例: 引用・escape 済み token を空白で連結した quoted phrase）を作る。単純な OR にはしない。
4. phrase term の SQL predicate は日本語 FTS5 index の phrase match を使用する。通常 term の standard predicate を OR で混ぜない。文字列 substring が morphology 上の隣接 token と一致しないケースを誤って拾う可能性があるため。
5. query token が 0 件の場合は phrase query を拒否するか、明確な no-match とする。空 token list を standard-only search に切り替えてはならない。

この案は現行 schema v2 の pre-tokenized FTS5 index を利用する。OCR-SEARCH 側では term node の match: "phrase" として実装案を追加し、Vaporetto token を空白連結した FTS5 quoted phrase を生成する。phrase predicate は日本語 FTS5 のみを使い、標準検索 predicate を OR で混ぜない。句読点・空白の除去、Vaporetto の token 境界、FTS5 phrase 構文の相互作用は native extension integration fixture で検証する。実行環境での test 結果はまだ未確認。

追加調査では、index builder の searchable-token filter は句読点だけの token を除外する一方、文字・数字を含む token 内の句読点は token 文字列に残すことが分かった。最終的な位置列は FTS5 unicode61 tokenizer が決めるため、「句読点を区切りとして無条件に正規化できる」とはまだ断定しない。fixture では Vaporetto の raw output、filter 後の token list、FTS5 が認識する token sequence、実際の phrase match 結果を段階別に確認する。

受け入れ候補 fixture:

- query "猫 犬" は本文 "猫 犬"、"猫、犬"、"猫。犬"、"猫\\n犬" に一致する。
- query "猫 犬" は本文 "猫と犬"、"犬と猫"、"猫犬" に一致しない（最後のケースは Vaporetto が本文をどう分割するかを確認して確定）。
- 句読点のみの token、emoji 等の searchable token を持たない入力は validation error とする。
- AND / OR / NOT の子として phrase term を含めても、既存 Boolean AST の評価・NOT の全 eligible rows semantics を維持する。
- phrase term は positive snippet term として扱う。snippet のハイライト位置が phrase を正確に表現できない場合は、既存 snippet 仕様を維持するか phrase-aware snippet を別途設計する。

初期 JSON UI は phrase を構造化 AST として送る。生文字列の引用符 parser は初期必須要件にしない。UI が引用符を独自解析するのではなく、phrase mode を明示した AST node を生成する。後日、検索式を直接入力する機能を追加する場合は OCR-SEARCH に parser を追加し、同じ AST semantics に変換する。 OCR-SEARCH 側では term node の `match: "phrase"` として表現する。phrase term は instance の required 設定にかかわらず日本語 index を必須とし、未設定・利用不能時は標準検索へ fallback せず SearchUnavailableError とする。

## 4.6 Web UI の日本語検索必須運用

BOOK-OCR-WEB-UI の実運用では日本語検索を常に用意する。日本語検索の利用不能は縮退可能な警告ではなく、検索サービスの利用不可状態とする。

現行 OCR-SEARCH API には Web UI の要件を満たさない点がある。OcrSearch constructor は index attach／Worker 作成の失敗を捕捉して standard-only に続行し、search() は tokenization 失敗や日本語検索 SQL の失敗時に標準検索へ fallback する。japaneseEnabled は index attach と Worker 作成を示すだけで、Worker の ready 完了を保証しない。ready() は Worker readiness を待てるが、現状の fallback 動作を無効にはしない。

このため、Web UI が日本語検索を必須にできるよう、OCR-SEARCH に strict / required mode を追加する方針とする。

- API 案: japanese option に required: true を指定する。required が true の場合、index／extension 不在、attach／validation 失敗、Worker startup failure、tokenization failure、Worker runtime failure、日本語 FTS query failure を検索失敗として扱い、standard-only fallback を禁止する。
- required mode では構築時の初期化失敗を握りつぶさない。失敗を安定した SearchUnavailableError（または専用 error code）として consumer に通知する。
- ready() は実際に Worker が ready になるまで resolve せず、失敗時は reject する。Web UI は startup readiness が成功するまで検索 API を ready にしない。
- 稼働中の障害も strict mode の検索要求で失敗として返す。Worker の bounded restart が継続中なら starting／recovering、再試行上限到達などで回復不能なら unavailable と区別できる状態情報を公開する。
- OCR-SEARCH に consumer 向けの状態取得 API（例: getStatus() または read-only status property）を追加する。最低限 starting / ready / recovering / unavailable / closed、安定した code、retryable を返す。内部 stack やローカルパスは status に含めない。
- UI は「検索サービス利用不可」と安全な理由（例: index 不在／extension 初期化失敗／Worker 起動失敗／Worker 回復中）を表示する。内部 stack、SQL、ローカルファイルパス、OCR 本文、認証情報は表示しない。
- 復旧後に自動で ready に戻す場合は、status が ready に遷移したことを確認してから API を再び利用可能にする。回復不能状態ではプロセス再起動を案内する。

これは BOOK-OCR-WEB-UI consumer の運用要件であり、OCR-SEARCH package の optional Japanese search／standard fallback の既定動作は維持する。required mode を明示的に選んだ consumer に限り strict behavior とする。

### 4.7 OCR-SEARCH required mode / readiness の API 契約案

既存 API の後方互換性を維持しつつ、consumer が strict mode を選べる形にする。

初期 API 案:

```ts
const search = new OcrSearch({
  database,
  japanese: {
    indexPath,
    extensionPath,
    busyTimeoutMs: 500,
    required: true,
  },
});

await search.ready(signal);
const status = search.getJapaneseStatus();
```

- required は false / 未指定が既定値。既存 consumer の optional + fallback 動作を維持する。
- required: true では japanese option 自体が必須。省略時は constructor で設定エラーにする。
- constructor はファイル存在・DB attach・schema validation・Worker 作成など同期的に判定できる失敗を握りつぶさず、安定した SearchUnavailableError として通知する。
- Worker 内の extension load、index metadata 検証、Vaporetto probe を含む非同期初期化は ready() が完了条件とする。
- ready() は Worker が ready になるまで resolve しない。起動中・bounded retry 中は待機し、再試行上限到達または回復不能時は reject する。
- required mode の search() は各 term の tokenization、Worker request、Japanese FTS SQL 実行のいずれかが失敗した場合、standard-only で再試行せず SearchUnavailableError / SearchWorkerError を返す。
- Worker の一時停止・再起動中に status を recovering とし、検索 API は利用不可応答にする。Worker が再び ready になった後は検索を再開できる。closed は終端状態。
- getJapaneseStatus() は副作用のない snapshot を返す。少なくとも status、stable code、retryable を含め、内部 Error object、stack、path、SQL は返さない。status は starting / ready / recovering / unavailable / closed を基本とする。
- status snapshot の取得と検索実行の間に Worker が停止する race はあり得るため、status を確認しただけで検索成功を保証したとは扱わない。search() 自体も strict mode を守る。

OCR-SEARCH 側の実装案は getJapaneseStatus() に確定した。戻り値は { state, code, retryable }、未設定時は null。Web UI server はこの snapshot を読み、Web UI 固有の HTTP status / JSON schema に変換する。OCR-SEARCH 自体に HTTP endpoint は持たせない。

status の状態写像は Worker の実 lifecycle を踏まえて次のようにする。

| 内部 lifecycle | consumer status | 意味 |
|---|---|---|
| starting | starting | Worker startup / index validation 中 |
| ready | ready | Worker が ready handshake を完了 |
| terminating / backoff | recovering | Worker の再起動処理中 |
| idle + startup failure pending | recovering | 起動失敗後、次の ready/search demand による bounded retry 待ち |
| idle + no pending failure | unavailable | Worker が停止中。ready() demand によって再起動可能 |
| dead | unavailable | startup-error または retry limit 到達。自動回復しない |
| closed | closed | instance を close 済み |

status は検索要求の成功を保証しない。status 取得後に Worker が停止する race があるため、required mode の search() も個々の失敗を fallback せずエラーにする。ready() は bounded retry を待つが、deterministic startup-error は terminal なのでプロセス設定・index 修正後の再起動を要する。

## 5. UI の条件編集モデル

基本操作は、利用者が条件を一つずつ追加する方式とする。検索条件を編集してから検索を実行する。入力のたびに自動検索する方式は初期対象としない。

条件編集 UI は、条件の追加・編集・削除と AND / OR / NOT の指定を提供する。将来のグループ化に備え、内部状態は単純な一次元配列に固定せず、グループを表現できる構造を検討する。

UI の編集途中状態と、API に送る検証済み AST は分離する。未完成の条件を編集状態として保持できる一方、不完全な AST を検索 API に送らない。

グループ編集 UI の初期提供範囲は未確定。Boolean 検索の中核ではグループ化を扱える設計にし、画面上の操作性・実装段階は詳細設計で決める。

## 6. 属性フィルター

キーワード Boolean 条件と、ラベル・書籍・ページ番号・レビュー状態等の属性条件を区別して表現する方向とする。属性条件は API 上で独立した filters 領域に置き、検索エンジン内部でキーワード条件と AND 結合して実行する案を基本とする。

現行 OCR-SEARCH には reviewed と label のフィルターがある。label は完全一致。書籍名・book ID・ページ番号やページ範囲の扱いは既存 API / DB 関係を確認してから追加する。

ページ番号は `file_name` の文字列だけで単純比較できるとは限らない（例: `020.webp`、`030-031.webp`）。`pages` の関連付け、ページ範囲の意味、未関連レコードの扱いを確認する。

属性条件の正式なフィールド名・一致方式・NULL の扱い・複数条件の論理は未確定。

## 7. 検索順・ページネーション・スコアリング

- 検索結果の順序は OCR-SEARCH が決定する。
- BOOK-OCR-WEB-UI は返却順を変更・再ランキングしない。
- スコアリング再導入は OCR-SEARCH 側の課題とし、通常検索と日本語検索で比較可能な順位をどう得るかを別途設計する。
- ページネーションは検索順・スコアリング方式と整合する形で設計する。現行 UI にはページネーションがなく、OCR-SEARCH の offset / afterId の利用可能性を確認する。

スコアの計算式、順位統合方式、total count の提供、cursor / offset の選択は未確定。

## 8. 検索診断・トレース

検索動作の調査を容易にするため、OCR-SEARCH に検索診断情報を生成する共通の仕組みを設ける方向とする。Boolean 検索専用ではなく、通常検索・日本語検索・将来の属性フィルターやスコアリングにも使えるものとする。

診断情報の候補:

- 入力 AST と検証・正規化後 AST
- 検索モード（standard-only / standard + Japanese）。required mode では fallback が起きた場合、検索結果を返さずエラーとする。
- term ごとの処理内容、必要に応じて形態素解析結果
- AND / OR / NOT の構築結果
- クエリ構築の段階と各段階の処理時間
- 結果件数、検索実行時間
- 必要な場合の SQL テンプレート、バインドパラメーター、実行計画

SQL 全文やパラメーターの常時出力は必須としない。まず AST・検索方式・トークン化・クエリ構築・処理時間を追えることを重視する。SQL / EXPLAIN QUERY PLAN は必要時の詳細診断として扱う。

診断情報の受け渡し先は JSON レスポンスを第一候補とし、サーバーコンソール出力も補助的に検討する。ブラウザーの `console.debug()` は送受信内容を確認する補助とし、OCR-SEARCH 内部の処理を UI 側で推測して記録する代替にはしない。

診断はサーバー側で明示的に許可された場合だけ有効にする。クライアントからの debug 指定だけで SQL や内部情報を無条件に公開しない。通常運用では無効を既定とする。OCR 本文、認証情報、ローカルパス、機密性のあるバインド値を不用意にログ・レスポンスへ含めない。エラー時は安全なエラー情報と request ID / 処理段階を返し、内部詳細はサーバーログと照合できるようにする。

診断 JSON の schema、level、request ID の形式、計測範囲、ログの保持方針は未確定。

現行の公開 API（src/index.ts、src/ocr-search.ts、src/standard-search.ts）には共通 diagnostics / trace contract は公開されていない。現時点で検索結果は results、returned、offset、limit、nextAfterId を持つ。diagnostics は既存 result の通常利用を壊さない optional field または別 API として設計する。

診断の実行制御は次の契約を基本とする。

- OCR-SEARCH の search request に diagnostics level を指定できる API を設ける場合でも、既定値は off とする。
- BOOK-OCR-WEB-UI server は設定で許可された場合だけ diagnostics を OCR-SEARCH に要求する。ブラウザー入力から直接 diagnostics level を昇格させない。
- request ID は Web UI server が発行し、diagnostics context に渡す。OCR-SEARCH は同じ ID を記録・返却するが、HTTP correlation ID の生成主体にはならない。
- 診断の生成は検索実行と同じ request scope に限定し、グローバル mutable な「直近の SQL」などの共有状態を使わない。並列 request の診断が混ざらないことをテストする。
- SQL template と bind parameters は detail のみ。bind parameters は値を無条件に公開せず、型・長さ・安全な分類を基本にし、必要な値のみ明示 allowlist で出す。OCR query 自体も個人情報を含み得るため、summary の AST / tokens も server-side only または明示的な運用許可の対象とする。
- diagnostics の失敗によって検索結果や検索可用性を失敗させない。診断は best-effort とし、計測不能時は diagnostics error code のみ記録する。

診断は次の二段階を候補とする。

- summary: request ID、検索モード、正規化 AST、term ごとの Vaporetto tokens、SQL compile 時間、DB query 時間、返却件数、終了状態。
- detail: summary に加え、生成 SQL template、bind parameter の型・値（機密値は redaction）、必要時の EXPLAIN QUERY PLAN。

OCR-SEARCH は計測と構造化診断データの生成を担当し、request ID の生成・認証・診断の有効化判断・外部への公開可否は Web UI server が担当する。診断有効化はサーバー設定で制御し、ブラウザーの request flag だけでは有効化しない。SQL と bind 値は detail level のみとし、OCR 本文・パス・認証情報を含めない。console logger は補助 sink とし、JSON の構造化データを正とする。

## 9. セキュリティ・運用上の原則

- ブラウザーから DB / OCR-SEARCH に直接アクセスさせない。
- JSON API も既存の認証・認可・Origin / CSRF 対策の対象とする。
- AST の深さ、ノード数、子要素数、term 長等の上限をサーバー側で強制する。現行 OCR-SEARCH v0.5.0 の制限を基準にし、拡張時も無制限にしない。
- SQL は prepared statement を使用し、利用者入力を SQL 文字列へ直接連結しない。
- 診断情報を通常運用で無効にできるようにする。
- 検索語や OCR 本文、トークン、Cookie、セッション ID、ローカルパスを不用意にログへ出さない。
- 低リソース環境を前提に、不要な Worker、過剰な並列検索、大量の診断データを避ける。

## 10. 責務分担の原則

| 領域 | 主な責務 |
|---|---|
| BOOK-OCR-WEB-UI フロントエンド | 条件編集、入力状態、JSON API 通信、結果・診断表示 |
| BOOK-OCR-WEB-UI サーバー | 認証・認可、Origin 検証、API 入力検証、OCR-SEARCH 呼び出し、JSON 応答 |
| OCR-SEARCH | AST の意味・検証、検索語処理、通常 / 日本語検索、Boolean 評価、属性フィルター、順位決定、検索診断 |
| SQLite / 検索 index | OCR-SEARCH が定めた検索方式に基づくデータ検索 |

検索構文・フレーズの意味・形態素解析・Boolean 評価・検索順位を UI に実装しない。UI は検索エンジンの返却順を維持する。

## 11. 未決事項一覧

詳細実装仕様に進む前に、少なくとも次を確定する。

1. フレーズ一致: Japanese-index-enabled 経路の実装と fixture は追加済み。Vaporetto native extension を含むローカル test で句読点・空白・助詞・複合語の実際の一致集合を確認する。
2. 引用符構文: ASCII / 全角引用符、エスケープ、空フレーズ、不正な引用符の扱い。
3. term の意味: 空白を含まない通常 term の分割・トークン化と、フレーズの境界。
4. Boolean UI: 初期 UI でグループ化操作を提供するか、後続段階にするか。
5. API: 正式な path、request / response schema、limit、total count、エラー形式。
6. UI 移行: 現行 SSR / 通常フォーム中心の構成から非同期 JSON UI へ移行する範囲と方法。
7. 属性条件: 書籍・ページ番号のデータモデル、条件形式、一致規則。
8. 診断: summary / detail の JSON schema、計測境界、SQL / bind parameter の redaction と公開条件。
9. スコアリングとページネーション: 順位方式、cursor / offset、件数情報。
10. OCR-SEARCH の API / package version と BOOK-OCR-WEB-UI の導入順序・互換性。
11. required mode の status snapshot と HTTP readiness 応答の状態・エラー code 対応表。
12. diagnostics の保存・表示場所（server log / developer-only response）と保持期間。

## 12. 次の作業段階と実装へ進む前の原則

OCR-SEARCH 側では required mode / readiness-status と phrase AST / FTS5 phrase compiler の実装案を別々の Draft PR にまとめた（PR #10、PR #11）。PR #11 は PR #10 を base とする stacked PR。いずれも build / test は未実行で、ローカル検証待ちである。

次の設計段階は diagnostics のデータ契約を確定すること。summary / detail の schema、計測境界、request ID の受け渡し、並列 request の分離、redaction、best-effort の失敗扱いを具体化する。

この文書は設計方針を記録するものであり、これだけを根拠に BOOK-OCR-WEB-UI の実装を開始しない。OCR-SEARCH の strict mode / readiness-status と phrase の Draft PR をローカル検証・修正した後、diagnostics の API とテストを整備する。その後 BOOK-OCR-WEB-UI の詳細実装仕様と受け入れテストを作成する。

実装は小さな段階に分け、OCR-SEARCH の検索意味と API を先に検証し、その後 BOOK-OCR-WEB-UI の JSON API と UI を接続する。ユーザー環境での `npm ci`、build、test はユーザーが実行する。
