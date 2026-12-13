import type { QueryNode } from "ocr-search";

export interface SearchTermExpression {
  id: string;
  kind: "term";
  value: string;
  negated: boolean;
  match?: "phrase";
}

export interface SearchGroupExpression {
  id: string;
  kind: "group";
  operator: "and" | "or";
  children: SearchExpression[];
  negated: boolean;
}

export type SearchExpression = SearchTermExpression | SearchGroupExpression;

/** Set or clear phrase matching for one term without mutating the editor tree. */
export function setTermMatch(
  expression: SearchExpression,
  targetId: string,
  match: "phrase" | undefined,
): SearchExpression {
  if (expression.kind === "term") {
    if (expression.id !== targetId) return expression;
    const term = { ...expression };
    if (match) term.match = match;
    else delete term.match;
    return term;
  }
  return {
    ...expression,
    children: expression.children.map((child) => setTermMatch(child, targetId, match)),
  };
}

export interface QueryMetrics {
  nodes: number;
  depth: number;
  maxChildren: number;
}

export function createInitialExpression(id = "term-1"): SearchGroupExpression {
  return {
    id: "root",
    kind: "group",
    operator: "and",
    negated: false,
    children: [{ id, kind: "term", value: "", negated: false }],
  };
}

/** Convert the editable tree directly to OCR-SEARCH's structured AST. */
export function toQueryNode(expression: SearchExpression): QueryNode {
  if (expression.kind === "term") {
    const term: QueryNode = expression.match === "phrase"
      ? { type: "term", value: expression.value, match: "phrase" }
      : { type: "term", value: expression.value };
    return expression.negated ? { type: "not", node: term } : term;
  }

  if (expression.children.length === 0) {
    throw new Error("検索グループには条件が必要です。");
  }
  const children = expression.children.map(toQueryNode);
  const grouped: QueryNode = children.length === 1
    ? children[0]!
    : { type: expression.operator, nodes: children };
  return expression.negated ? { type: "not", node: grouped } : grouped;
}

/** Measure the actual AST, including implicit group and NOT nodes. */
export function measureQuery(node: QueryNode): QueryMetrics {
  let nodes = 0;
  let depth = 0;
  let maxChildren = 0;
  const stack: Array<{ node: QueryNode; depth: number }> = [{ node, depth: 1 }];

  while (stack.length > 0) {
    const current = stack.pop()!;
    nodes += 1;
    depth = Math.max(depth, current.depth);
    if (current.node.type === "not") {
      stack.push({ node: current.node.node, depth: current.depth + 1 });
    } else if (current.node.type === "and" || current.node.type === "or") {
      maxChildren = Math.max(maxChildren, current.node.nodes.length);
      for (let index = current.node.nodes.length - 1; index >= 0; index -= 1) {
        stack.push({ node: current.node.nodes[index]!, depth: current.depth + 1 });
      }
    }
  }

  return { nodes, depth, maxChildren };
}

export function expressionFromQueryNode(node: QueryNode, nextId: () => string): SearchExpression {
  if (node.type === "term") {
    return {
      id: nextId(),
      kind: "term",
      value: node.value,
      negated: false,
      ...(node.match === "phrase" ? { match: "phrase" as const } : {}),
    };
  }

  if (node.type === "not") {
    const child = expressionFromQueryNode(node.node, nextId);
    child.negated = !child.negated;
    return child;
  }

  return {
    id: nextId(),
    kind: "group",
    operator: node.type,
    negated: false,
    children: node.nodes.map((child) => expressionFromQueryNode(child, nextId)),
  };
}

export function expressionFromRootQuery(node: QueryNode, nextId: () => string): SearchGroupExpression {
  const expression = expressionFromQueryNode(node, nextId);
  if (expression.kind === "group" && !expression.negated) return expression;
  return {
    id: "root",
    kind: "group",
    operator: "and",
    negated: false,
    children: [expression],
  };
}
