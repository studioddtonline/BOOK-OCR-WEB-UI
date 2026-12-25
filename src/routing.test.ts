import assert from "node:assert/strict";
import { test } from "node:test";
import { matchRoutes } from "react-router";
import type { RouteObject } from "react-router";
import { APP_BASE_PATH, canonicalRootRedirectLocation } from "./routing.js";

const discoveryRoutes = [
  {
    id: "root",
    children: [{ id: "index", index: true }, { id: "login", path: "login" }],
  },
] satisfies RouteObject[];

test("the trailing-slash basename matches the lazy-discovery ancestor and app root", () => {
  assert.equal(APP_BASE_PATH, "/web/");
  assert.deepEqual(
    matchRoutes(discoveryRoutes, "/web", APP_BASE_PATH)?.map((match) => match.route.id),
    ["root", "index"],
  );
  assert.deepEqual(
    matchRoutes(discoveryRoutes, "/web/", APP_BASE_PATH)?.map((match) => match.route.id),
    ["root", "index"],
  );
});

test("the trailing-slash basename matches the login route", () => {
  assert.deepEqual(
    matchRoutes(discoveryRoutes, "/web/login", APP_BASE_PATH)?.map((match) => match.route.id),
    ["root", "login"],
  );
});

test("canonical app root redirect adds trailing slash and preserves search params", () => {
  assert.equal(
    canonicalRootRedirectLocation("https://example.test/web?q=%E6%97%A5%E6%9C%AC&page=2"),
    "/web/?q=%E6%97%A5%E6%9C%AC&page=2",
  );
});

test("canonical app root URL does not redirect when slash is present", () => {
  assert.equal(canonicalRootRedirectLocation("https://example.test/web/?q=test"), null);
});

test("non-root app paths are never treated as canonical root redirects", () => {
  for (const pathname of [
    "/web/_.data",
    "/web/login",
    "/web/logout",
    "/web/records/123",
    "/web/books/456",
    "/web/web/_.data",
  ]) {
    assert.equal(
      canonicalRootRedirectLocation(`https://example.test${pathname}`),
      null,
      pathname,
    );
  }
});
