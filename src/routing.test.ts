import assert from "node:assert/strict";
import { test } from "node:test";
import { APP_BASE_PATH, canonicalRootRedirectLocation } from "./routing.js";

test("the app basename remains the canonical trailing-slash path", () => {
  assert.equal(APP_BASE_PATH, "/web/");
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
      canonicalRootRedirectLocation("https://example.test" + pathname),
      null,
      pathname,
    );
  }
});