import assert from "node:assert/strict";
import test from "node:test";
import type { QueryNode } from "ocr-search";
import {
  expressionFromRootQuery,
  measureQuery,
  toQueryNode,
  type SearchGroupExpression,
} from "./search-query.js";

test("builds nested AND/OR/NOT expressions without string parsing", () => {
  const expression: SearchGroupExpression = {
    id: "root",
    kind: "group",
    operator: "and",
    negated: false,
    children: [
      { id: "a", kind: "term", value: "押井守", negated: false },
      {
        id: "nested",
        kind: "group",
        operator: "or",
        negated: false,
        children: [
          { id: "b", kind: "term", value: "宮崎駿", negated: false },
          { id: "c", kind: "term", value: "庵野秀明", negated: true },
        ],
      },
    ],
  };

  assert.deepEqual(toQueryNode(expression), {
    type: "and",
    nodes: [
      { type: "term", value: "押井守" },
      {
        type: "or",
        nodes: [
          { type: "term", value: "宮崎駿" },
          { type: "not", node: { type: "term", value: "庵野秀明" } },
        ],
      },
    ],
  });
});

test("counts implicit groups and NOT nodes in the AST limits", () => {
  const query: QueryNode = {
    type: "and",
    nodes: [
      { type: "term", value: "A" },
      {
        type: "or",
        nodes: [
          { type: "term", value: "B" },
          { type: "not", node: { type: "term", value: "C" } },
        ],
      },
    ],
  };

  assert.deepEqual(measureQuery(query), { nodes: 6, depth: 4, maxChildren: 2 });
});

test("collapses a one-child editor group because OCR-SEARCH groups require at least two children", () => {
  const expression: SearchGroupExpression = {
    id: "root",
    kind: "group",
    operator: "or",
    negated: false,
    children: [{ id: "only", kind: "term", value: "term", negated: false }],
  };
  assert.deepEqual(toQueryNode(expression), { type: "term", value: "term" });
});

test("restores a structured query into an editable tree and round-trips it", () => {
  const query: QueryNode = {
    type: "or",
    nodes: [
      { type: "term", value: "A" },
      { type: "not", node: { type: "and", nodes: [
        { type: "term", value: "B" },
        { type: "term", value: "C", match: "phrase" },
      ] } },
    ],
  };
  let id = 0;
  const restored = expressionFromRootQuery(query, () => `n${++id}`);
  assert.deepEqual(toQueryNode(restored), query);
});
