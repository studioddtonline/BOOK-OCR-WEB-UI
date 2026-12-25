import assert from "node:assert/strict";
import { test } from "node:test";
import { matchRoutes } from "react-router";
import type { RouteObject } from "react-router";
import {
  APP_ROUTER_BASENAME,
  canonicalRootRedirectLocation,
} from "./routing.js";

const routes = [
  {
    id: "root",
    children: [
      { id: "home", index: true },
      { id: "login", path: "login" },
    ],
  },
] satisfies RouteObject[];

test("router basename omits the canonical URL's trailing slash", () => {
  assert.equal(APP_ROUTER_BASENAME, "/web");
});

test("router basename matches the app root ancestor used by lazy route discovery", () => {
  const matches = matchRoutes(routes, "/web", APP_ROUTER_BASENAME);

  assert.deepEqual(
    matches?.map((match) => match.route.id),
    ["root", "home"],
  );
});

test("router basename still matches nested application routes", () => {
  const matches = matchRoutes(routes, "/web/login", APP_ROUTER_BASENAME);

  assert.deepEqual(
    matches?.map((match) => match.route.id),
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
