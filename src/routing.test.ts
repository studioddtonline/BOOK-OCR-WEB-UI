import assert from "node:assert/strict";
import { test } from "node:test";
import { matchRoutes } from "react-router";
import type { RouteObject } from "react-router";
import {
  APP_BASE_PATH,
  APP_ROUTE_PATHS,
  APP_ROUTER_BASENAME,
  canonicalRootRedirectLocation,
} from "./routing.js";

// Keep this route-shape fixture aligned with app/routes.ts. It exercises the
// same React Router matcher used by the application, with every public route.
const routes = [
  {
    id: "root",
    children: [
      { id: "login", path: APP_ROUTE_PATHS.login },
      { id: "logout", path: APP_ROUTE_PATHS.logout },
      { id: "api-search", path: APP_ROUTE_PATHS.searchApi },
      { id: "api-search-status", path: APP_ROUTE_PATHS.searchStatusApi },
      { id: "home", index: true },
      { id: "record", path: APP_ROUTE_PATHS.record },
      { id: "book", path: APP_ROUTE_PATHS.book },
    ],
  },
] satisfies RouteObject[];

function matchedRouteIds(pathname: string): string[] | null {
  const matches = matchRoutes(routes, pathname, APP_ROUTER_BASENAME);
  return matches?.map((match) => match.route.id) ?? null;
}

test("public URL base path and router basename have distinct canonical forms", () => {
  assert.equal(APP_BASE_PATH, "/web/");
  assert.equal(APP_ROUTER_BASENAME, "/web");
});

test("lazy route discovery ancestor without trailing slash matches the index route", () => {
  assert.deepEqual(matchedRouteIds("/web"), ["root", "home"]);
});

test("trailing-slash basename rejects the ancestor path used by lazy discovery", () => {
  assert.equal(matchRoutes(routes, "/web", APP_BASE_PATH), null);
  assert.deepEqual(
    matchRoutes(routes, "/web", APP_ROUTER_BASENAME)?.map((match) => match.route.id),
    ["root", "home"],
  );
});

test("application root with trailing slash matches the index route", () => {
  assert.deepEqual(matchedRouteIds("/web/"), ["root", "home"]);
});

test("relative API URLs resolve beneath the canonical application root", () => {
  const appRoot = new URL(APP_BASE_PATH, "https://example.test");
  assert.equal(new URL("api/search", appRoot).pathname, "/web/api/search");
  assert.equal(new URL("api/search/status", appRoot).pathname, "/web/api/search/status");
});

test("every public route matches with and without a trailing slash", () => {
  const cases: Array<[string, string[]]> = [
    ["/web/login", ["root", "login"]],
    ["/web/logout", ["root", "logout"]],
    ["/web/api/search", ["root", "api-search"]],
    ["/web/api/search/status", ["root", "api-search-status"]],
    ["/web/records/123", ["root", "record"]],
    ["/web/books/456", ["root", "book"]],
  ];

  for (const [pathname, expected] of cases) {
    assert.deepEqual(matchedRouteIds(pathname), expected, pathname);
    assert.deepEqual(matchedRouteIds(pathname + "/"), expected, pathname + "/");
  }
});

test("paths outside the application base path and lookalike prefixes do not match", () => {
  for (const pathname of [
    "/",
    "/login",
    "/webx",
    "/webx/login",
    "/web/unknown",
    "/web/records",
    "/web/books",
    "/web/web/_.data",
  ]) {
    assert.equal(matchedRouteIds(pathname), null, pathname);
  }
});

test("React Router matcher behavior for repeated slashes is explicit", () => {
  // The matcher treats a repeated slash at the app root as the index route,
  // but does not collapse repeated slashes inside a child route segment.
  assert.deepEqual(matchedRouteIds("/web//"), ["root", "home"]);
  assert.equal(matchedRouteIds("/web//login"), null);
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
    "/web/api/search",
    "/web/api/search/status",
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
