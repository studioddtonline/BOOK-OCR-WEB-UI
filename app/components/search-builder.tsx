import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import type { OcrSearchHit, QueryNode, SearchDiagnostics } from "ocr-search";
import { isJapaneseSearchAvailabilityCode } from "../../src/japanese-search-policy.js";
import {
  createInitialExpression,
  expressionFromRootQuery,
  measureQuery,
  setTermMatch,
  toQueryNode,
  type SearchExpression,
  type SearchGroupExpression,
} from "../../src/search-query.js";

export interface SearchBuilderLimits {
  maxDepth: number;
  maxNodes: number;
  maxChildren: number;
  maxTermCodePoints: number;
}

interface SearchBuilderProps {
  initialQuery: QueryNode | null;
  initialQueryError: string | null;
  limits: SearchBuilderLimits;
  defaultLimit: number;
  japaneseSearchStatus: import("../../src/japanese-search-policy.js").JapaneseSearchAvailability;
}

interface SearchApiResponse {
  diagnostics?: Omit<SearchDiagnostics, "detail">;
  result: {
    results: OcrSearchHit[];
    returned: number;
    offset: number;
    limit: number;
    hasMore: boolean;
    totalCount: number;
  };
}

function mapTree(
  node: SearchExpression,
  id: string,
  update: (target: SearchExpression) => SearchExpression,
): SearchExpression {
  if (node.id === id) return update(node);
  if (node.kind === "term") return node;
  return { ...node, children: node.children.map((child) => mapTree(child, id, update)) };
}

function updateGroup(
  root: SearchGroupExpression,
  id: string,
  update: (group: SearchGroupExpression) => SearchGroupExpression,
): SearchGroupExpression {
  return mapTree(root, id, (node) => node.kind === "group" ? update(node) : node) as SearchGroupExpression;
}

function canAppend(
  root: SearchGroupExpression,
  groupId: string,
  child: SearchExpression,
  limits: SearchBuilderLimits,
): boolean {
  let appended = false;
  const next = updateGroup(root, groupId, (group) => {
    if (group.children.length >= limits.maxChildren) return group;
    appended = true;
    return { ...group, children: [...group.children, child] };
  });
  if (!appended) return false;
  const metrics = measureQuery(toQueryNode(next));
  return metrics.nodes <= limits.maxNodes && metrics.depth <= limits.maxDepth && metrics.maxChildren <= limits.maxChildren;
}

function hasPositiveTerm(node: SearchExpression, negated = false): boolean {
  const currentNegation = negated !== node.negated;
  if (node.kind === "term") return !currentNegation && node.value.trim().length > 0;
  return node.children.some((child) => hasPositiveTerm(child, currentNegation));
}

function hasCompleteTerms(node: SearchExpression): boolean {
  if (node.kind === "term") return node.value.trim().length > 0;
  return node.children.every(hasCompleteTerms);
}

function hasValidTermLengths(node: SearchExpression, maximum: number): boolean {
  if (node.kind === "term") return Array.from(node.value.trim()).length <= maximum;
  return node.children.every((child) => hasValidTermLengths(child, maximum));
}

function termCount(node: SearchExpression): number {
  if (node.kind === "term") return 1;
  return node.children.reduce((total, child) => total + termCount(child), 0);
}

export function SearchBuilder(props: SearchBuilderProps) {
  const {
    initialQuery,
    initialQueryError,
    limits,
    defaultLimit,
    japaneseSearchStatus: initialJapaneseSearchStatus,
  } = props;

  const idCounter = useRef(0);
  const nextId = () => `node-${++idCounter.current}`;
  const [expression, setExpression] = useState<SearchGroupExpression>(() =>
    initialQuery
      ? expressionFromRootQuery(initialQuery, nextId)
      : createInitialExpression(nextId()),
  );
  const [results, setResults] = useState<OcrSearchHit[]>([]);
  const [lastQuery, setLastQuery] = useState<QueryNode | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [diagnosticsEnabled, setDiagnosticsEnabled] = useState(false);
  const [diagnostics, setDiagnostics] = useState<Omit<SearchDiagnostics, "detail"> | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(initialQueryError);
  const [japaneseSearchStatus, setJapaneseSearchStatus] = useState(initialJapaneseSearchStatus);
  const controller = useRef<AbortController | null>(null);
  const requestSequence = useRef(0);

  async function runSearch(query: QueryNode, offset: number, append: boolean, includeDiagnostics = diagnosticsEnabled): Promise<void> {
    controller.current?.abort();
    const currentController = new AbortController();
    controller.current = currentController;
    const sequence = ++requestSequence.current;
    setPending(true);
    setError(null);
    if (!append) {
      setResults([]);
      setLastQuery(null);
      setHasMore(false);
      setTotalCount(null);
      setDiagnostics(null);
    }

    try {
      const response = await fetch(new URL("api/search", window.location.href), {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, limit: defaultLimit, offset, ...(includeDiagnostics ? { diagnostics: true } : {}) }),
        signal: currentController.signal,
      });
      const payload = await response.json() as SearchApiResponse | { error?: string; diagnostics?: Omit<SearchDiagnostics, "detail"> };
      if (sequence !== requestSequence.current) return;
      if (!response.ok) {
        setDiagnostics("diagnostics" in payload ? payload.diagnostics ?? null : null);
        if ("code" in payload && isJapaneseSearchAvailabilityCode(payload.code) && typeof payload.code === "string") {
          setJapaneseSearchStatus({
            state: payload.code === "JAPANESE_SEARCH_RECOVERING" ? "recovering" :
              payload.code === "JAPANESE_SEARCH_INITIALIZING" ? "initializing" : "unavailable",
            code: payload.code,
            message: "error" in payload && payload.error ? payload.error : "日本語検索を利用できません。",
          });
        }
        if (response.status === 401) {
          throw new Error("ログイン期限が切れています。ログインし直してください。");
        }
        throw new Error("error" in payload && payload.error ? payload.error : "検索に失敗しました。");
      }
      if (!("result" in payload) || !payload.result || !Array.isArray(payload.result.results) ||
          !Number.isSafeInteger(payload.result.totalCount) || payload.result.totalCount < 0) {
        throw new Error("検索サーバーから不正な応答を受け取りました。");
      }

      setResults((current) => append ? [...current, ...payload.result.results] : payload.result.results);
      setHasMore(payload.result.hasMore);
      setTotalCount(payload.result.totalCount);
      setDiagnostics(payload.diagnostics ?? null);
      setLastQuery(query);
      setJapaneseSearchStatus({ state: "ready", code: "JAPANESE_SEARCH_READY", message: "日本語検索を利用できます。" });

      const url = new URL(window.location.href);
      url.searchParams.set("q", JSON.stringify(query));
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    } catch (caught) {
      if (currentController.signal.aborted || sequence !== requestSequence.current) return;
      setError(caught instanceof Error ? caught.message : "検索に失敗しました。");
    } finally {
      if (sequence === requestSequence.current) setPending(false);
    }
  }

  useEffect(() => {
    if (initialQuery) void runSearch(initialQuery, 0, false);
    return () => {
      controller.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (japaneseSearchStatus.state !== "initializing" && japaneseSearchStatus.state !== "recovering") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const response = await fetch(new URL("api/search/status", window.location.href), { credentials: "same-origin", cache: "no-store" });
        if (response.ok) {
          const next = await response.json() as typeof initialJapaneseSearchStatus;
          if (!stopped && next && ["initializing", "ready", "recovering", "unavailable"].includes(next.state)) {
            setJapaneseSearchStatus(next);
            if (next.state === "initializing" || next.state === "recovering") timer = setTimeout(() => void poll(), 1000);
            return;
          }
        }
      } catch { /* A status polling error is not a search error. */ }
      if (!stopped) timer = setTimeout(() => void poll(), 3000);
    };
    timer = setTimeout(() => void poll(), 500);
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [japaneseSearchStatus.state]);

  const metrics = measureQuery(toQueryNode(expression));
  const canSearch = hasPositiveTerm(expression) &&
    hasCompleteTerms(expression) &&
    hasValidTermLengths(expression, limits.maxTermCodePoints) &&
    metrics.nodes <= limits.maxNodes &&
    metrics.depth <= limits.maxDepth &&
    metrics.maxChildren <= limits.maxChildren;

  function markDirty(): void {
    controller.current?.abort();
    requestSequence.current += 1;
    setPending(false);
    setResults([]);
    setLastQuery(null);
    setHasMore(false);
    setTotalCount(null);
    setDiagnostics(null);
    setError(null);
  }

  function addTerm(groupId: string): void {
    const child: SearchExpression = { id: nextId(), kind: "term", value: "", negated: false };
    if (canAppend(expression, groupId, child, limits)) {
      markDirty();
      setExpression((current) => updateGroup(current, groupId, (group) => ({
        ...group,
        children: [...group.children, child],
      })));
    }
  }

  function addGroup(groupId: string): void {
    const child: SearchExpression = {
      id: nextId(),
      kind: "group",
      operator: "and",
      negated: false,
      children: [{ id: nextId(), kind: "term", value: "", negated: false }],
    };
    if (canAppend(expression, groupId, child, limits)) {
      markDirty();
      setExpression((current) => updateGroup(current, groupId, (group) => ({
        ...group,
        children: [...group.children, child],
      })));
    }
  }

  function removeNode(groupId: string, childId: string): void {
    markDirty();
    setExpression((current) => updateGroup(current, groupId, (group) => {
      if (group.children.length <= 1) return group;
      return { ...group, children: group.children.filter((child) => child.id !== childId) };
    }));
  }

  function canToggleNegation(nodeId: string): boolean {
    const next = mapTree(expression, nodeId, (node) => ({ ...node, negated: !node.negated }));
    try {
      const nextMetrics = measureQuery(toQueryNode(next));
      return nextMetrics.nodes <= limits.maxNodes && nextMetrics.depth <= limits.maxDepth && nextMetrics.maxChildren <= limits.maxChildren;
    } catch {
      return false;
    }
  }

  function toggleNegation(nodeId: string): void {
    const next = mapTree(expression, nodeId, (node) => ({ ...node, negated: !node.negated }));
    try {
      const nextMetrics = measureQuery(toQueryNode(next));
      if (nextMetrics.nodes <= limits.maxNodes && nextMetrics.depth <= limits.maxDepth && nextMetrics.maxChildren <= limits.maxChildren) {
        markDirty();
        setExpression(next as SearchGroupExpression);
      }
    } catch { /* Keep the current valid editor tree. */ }
  }

  function updateTerm(nodeId: string, value: string): void {
    markDirty();
    setExpression((current) => mapTree(current, nodeId, (node) =>
      node.kind === "term" ? { ...node, value } : node,
    ) as SearchGroupExpression);
  }

  function updateTermMatch(nodeId: string, match: "phrase" | undefined): void {
    markDirty();
    setExpression((current) => setTermMatch(current, nodeId, match) as SearchGroupExpression);
  }

  function updateOperator(groupId: string, operator: "and" | "or"): void {
    markDirty();
    setExpression((current) => updateGroup(current, groupId, (group) => ({ ...group, operator })));
  }

  function canAddTo(group: SearchGroupExpression, kind: "term" | "group"): boolean {
    if (group.children.length >= limits.maxChildren) return false;
    const candidate: SearchExpression = kind === "term"
      ? { id: "candidate-term", kind: "term", value: "", negated: false }
      : {
          id: "candidate-group",
          kind: "group",
          operator: "and",
          negated: false,
          children: [
            { id: "candidate-inner-term-a", kind: "term", value: "", negated: false },
            { id: "candidate-inner-term-b", kind: "term", value: "", negated: false },
          ],
        };
    return canAppend(expression, group.id, candidate, limits);
  }

  function renderNode(node: SearchExpression, parentId: string, depth: number, canRemove: boolean): ReactNode {
    if (node.kind === "term") {
      return (
        <div className="query-term" key={node.id}>
          <label className="query-negation">
            <input type="checkbox" checked={node.negated} disabled={pending || !canToggleNegation(node.id)} onChange={() => toggleNegation(node.id)} />
            NOT
          </label>
          <div className="query-term-field">
            <input
              type="search"
              aria-label="検索語"
              placeholder="検索語を入力"
              value={node.value}
              onChange={(event) => updateTerm(node.id, event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void submitSearch();
                }
              }}
            />
            <span className="query-term-count">{Array.from(node.value).length}/{limits.maxTermCodePoints}</span>
            <label className="query-match-mode">
              <input
                type="checkbox"
                checked={node.match === "phrase"}
                disabled={pending}
                onChange={(event) => updateTermMatch(node.id, event.currentTarget.checked ? "phrase" : undefined)}
              />
              順序一致のフレーズ
            </label>
            {node.match === "phrase" ? (
              <span className="meta">日本語 index で隣接 token を指定順に照合します。</span>
            ) : null}
          </div>
          <button type="button" className="button-secondary" disabled={pending || !canRemove} onClick={() => removeNode(parentId, node.id)}>削除</button>
        </div>
      );
    }

    return (
      <div className="query-nested" key={node.id}>
        <div className="query-nested-heading">
          <label className="query-negation">
            <input type="checkbox" checked={node.negated} disabled={pending || !canToggleNegation(node.id)} onChange={() => toggleNegation(node.id)} />
            NOT グループ
          </label>
          <button type="button" className="button-secondary" disabled={pending || !canRemove} onClick={() => removeNode(parentId, node.id)}>グループ削除</button>
        </div>
        {renderGroup(node, depth, false)}
      </div>
    );
  }

  function renderGroup(group: SearchGroupExpression, depth: number, isRoot: boolean): ReactNode {
    return (
      <fieldset className="query-group" key={group.id} style={{ marginLeft: isRoot ? 0 : undefined }}>
        <legend>{isRoot ? "検索条件" : "条件グループ"}</legend>
        <div className="query-group-heading">
          <label>
            条件の結合
            <select value={group.operator} onChange={(event) => updateOperator(group.id, event.currentTarget.value as "and" | "or")}>
              <option value="and">AND（すべて一致）</option>
              <option value="or">OR（いずれか一致）</option>
            </select>
          </label>
          <span className="meta">階層 {depth}/{limits.maxDepth} · {group.children.length}/{limits.maxChildren} 条件</span>
        </div>
        <div className="query-children">
          {group.children.map((child) => renderNode(child, group.id, depth + 1, group.children.length > 1))}
        </div>
        <div className="query-actions">
          <button type="button" className="button-secondary" disabled={pending || !canAddTo(group, "term")} onClick={() => addTerm(group.id)}>＋ 検索語</button>
          <button type="button" className="button-secondary" disabled={pending || !canAddTo(group, "group")} onClick={() => addGroup(group.id)}>＋ 条件グループ</button>
        </div>
      </fieldset>
    );
  }

  async function submitSearch(): Promise<void> {
    let query: QueryNode;
    try {
      query = toQueryNode(expression);
      const currentMetrics = measureQuery(query);
      if (currentMetrics.nodes > limits.maxNodes || currentMetrics.depth > limits.maxDepth || currentMetrics.maxChildren > limits.maxChildren) {
        setError("検索式が AST の上限を超えています。条件を減らしてください。");
        return;
      }
      if (!hasPositiveTerm(expression)) {
        setError("NOT だけでは検索できません。少なくとも1つの肯定条件を指定してください。");
        return;
      }
      if (!hasValidTermLengths(expression, limits.maxTermCodePoints)) {
        setError(`検索語は最大${limits.maxTermCodePoints} Unicode コードポイントです。`);
        return;
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "検索式を構築できませんでした。");
      return;
    }
    await runSearch(query, 0, false);
  }

  return (
    <main className="container search-page">
      <h1>OCR 検索</h1>
      <section className="panel search-builder-panel">
        <div className="search-builder-intro">
          <p>検索語と条件グループを追加し、AND / OR / NOT を組み合わせて検索式を構築します。</p>
          <p className="meta">AST 上限: {limits.maxNodes} ノード・深さ {limits.maxDepth}・グループ内 {limits.maxChildren} 条件・検索語 {limits.maxTermCodePoints} コードポイント</p>
        </div>
        {renderGroup(expression, 1, true)}
        <div className="search-diagnostics-toggle">
          <label>
            <input type="checkbox" checked={diagnosticsEnabled} disabled={pending} onChange={(event) => setDiagnosticsEnabled(event.currentTarget.checked)} />
            検索診断情報を取得
          </label>
          <span className="meta">実行時間・処理段階・件数のみ。SQL や検索語は含みません。</span>
        </div>
        <div className="search-submit-row">
          <span className="meta">現在 {metrics.nodes}/{limits.maxNodes} ノード · {termCount(expression)} 検索語</span>
          <button type="button" disabled={pending || !canSearch} onClick={() => void submitSearch()}>
            {pending ? "検索中…" : "検索"}
          </button>
        </div>
        {error ? <p className="error" role="alert">{error}</p> : null}
        {japaneseSearchStatus.state !== "ready" ? (
          <p className="notice" role="status">
            {japaneseSearchStatus.message}
            {japaneseSearchStatus.state === "unavailable" ? " 通常検索へのフォールバックは行いません。" : null}
          </p>
        ) : null}
      </section>

      <section className="search-results" aria-live="polite">
        {diagnostics ? (
          <details className="diagnostics-panel" open>
            <summary>検索診断情報 · {diagnostics.requestId}</summary>
            <p className="meta">結果: {diagnostics.outcome} · 実行モード: {diagnostics.mode} · 合計 {diagnostics.totalDurationMs.toFixed(2)} ms</p>
            <table>
              <thead><tr><th>段階</th><th>状態</th><th>時間</th><th>コード</th></tr></thead>
              <tbody>
                {(Object.entries(diagnostics.stages) as Array<[keyof SearchDiagnostics["stages"], SearchDiagnostics["stages"][keyof SearchDiagnostics["stages"]]]>).map(([name, stage]) => (
                  <tr key={name}>
                    <th>{({ parse: "解析", tokenize: "トークン化", compile: "条件コンパイル", database: "DB検索" })[name]}</th>
                    <td>{stage.outcome}</td>
                    <td>{stage.durationMs === null ? "—" : `${stage.durationMs.toFixed(2)} ms`}</td>
                    <td>{stage.code ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="meta">AST {diagnostics.counts.astNodes ?? "—"} ノード · 検索語 {diagnostics.counts.terms ?? "—"} · フレーズ {diagnostics.counts.phraseTerms ?? "—"} · token {diagnostics.counts.tokens ?? "—"} · 返却 {diagnostics.counts.returned ?? "—"}</p>
          </details>
        ) : null}
        <div className="search-results-heading">
          <h2>検索結果</h2>
          <span className="meta">総ヒット数 {totalCount ?? "—"} 件 · 表示中 {results.length} 件</span>
        </div>
        {results.map((hit) => (
          <article className="result" key={hit.id}>
            <h3><Link to={`/records/${hit.id}`}>{hit.label || "（ラベルなし）"} / {hit.fileName || "（ファイル名なし）"}</Link></h3>
            <p className="meta">ID: {hit.id} · {hit.reviewed !== 0 ? "レビュー済み" : "未レビュー"}</p>
            <p className="snippet">{hit.snippet}</p>
          </article>
        ))}
        {lastQuery && results.length === 0 && !pending ? <p>該当する結果はありません。</p> : null}
        {hasMore ? (
          <div className="actions">
            <button type="button" className="button-secondary" disabled={pending} onClick={() => lastQuery && void runSearch(lastQuery, results.length, true)}>
              {pending ? "読み込み中…" : "さらに読み込む"}
            </button>
          </div>
        ) : null}
      </section>
      <p className="meta">検索結果の順序は OCR-SEARCH の順位を維持します。</p>
    </main>
  );
}
