import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalRootRedirectLocation } from "./routing.js";

test("canonical root redirect adds trailing slash and preserves search params", () => {
  assert.equal(
    canonicalRootRedirectLocation("https://example.test/web?q=%E6%97%A5%E6%9C%AC&page=2"),
    "/web/?q=%E6%97%A5%E6%9C%AC&page=2",
  );
});

test("canonical root URL does not redirect when slash is present", () => {
  assert.equal(canonicalRootRedirectLocation("https://example.test/web/?q=test"), null);
});
