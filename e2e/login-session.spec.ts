import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { expect, test, type Page, type TestInfo } from "@playwright/test";

type FixtureState = {
  authDatabasePath: string;
  loginToken: string;
};

function loadFixture(testInfo: TestInfo): FixtureState {
  const path = testInfo.config.metadata["fixtureStatePath"];
  if (typeof path !== "string") {
    throw new Error("Playwright metadata.fixtureStatePath is not configured");
  }
  return JSON.parse(readFileSync(path, "utf8")) as FixtureState;
}

function monitorBrowserErrors(page: Page): () => Promise<void> {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  page.on("response", (response) => {
    if (response.status() >= 400) {
      errors.push(`HTTP ${response.status()}: ${response.request().method()} ${response.url()}`);
    }
  });
  page.on("requestfailed", (request) => {
    const reason = request.failure()?.errorText ?? "unknown";
    if (reason !== "net::ERR_ABORTED") {
      errors.push(`request failed: ${request.method()} ${request.url()} (${reason})`);
    }
  });
  return async () => expect(errors, errors.join("\n")).toEqual([]);
}

async function submitLogin(page: Page, fixture: FixtureState, submitBy: "click" | "enter" = "click"): Promise<void> {
  const responsePromise = page.waitForResponse((response) =>
    response.request().method() === "POST" &&
    new URL(response.url()).pathname === "/web/login.data",
  );
  const tokenInput = page.getByLabel("ログイントークン");
  await tokenInput.fill(fixture.loginToken);
  if (submitBy === "enter") {
    await tokenInput.press("Enter");
  } else {
    await page.getByRole("button", { name: "ログイン" }).click();
  }

  const response = await responsePromise;
  expect(response.status()).toBe(202);
  const payload = await response.text();
  expect(payload).toContain("redirect");
  expect(payload).toContain("/");
  await page.waitForURL("**/web/");
  await expect(page.getByRole("heading", { name: "OCR 検索" })).toBeVisible();
}

test("E2E-01: unauthenticated root navigation renders the login page", async ({ page }, testInfo) => {
  const fixture = loadFixture(testInfo);
  const assertNoBrowserErrors = monitorBrowserErrors(page);

  await page.goto("./");
  await page.waitForURL("**/web/login");
  await expect(page.getByRole("heading", { name: "BOOK-OCR Web UI" })).toBeVisible();
  await expect(page.getByLabel("ログイントークン")).toBeVisible();

  await assertNoBrowserErrors();
});

test("E2E-02: successful SPA login redirect renders the authenticated search page", async ({ page }, testInfo) => {
  const fixture = loadFixture(testInfo);
  const assertNoBrowserErrors = monitorBrowserErrors(page);
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));

  await page.goto("login");
  await submitLogin(page, fixture);

  await expect(page.getByText("検索条件", { exact: true })).toBeVisible();
  await expect(page.getByLabel("検索語")).toBeVisible();
  await expect(page.getByRole("button", { name: "検索", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "ログアウト" })).toBeVisible();

  expect(requests.some((url) => new URL(url).pathname === "/web.data")).toBe(false);
  expect(requests.some((url) => /__manifest|manifest.*paths=/i.test(url))).toBe(false);

  const cookies = await page.context().cookies();
  const sessionCookie = cookies.find((cookie) => cookie.name === "ocrweb_session");
  expect(sessionCookie).toBeDefined();
  expect(sessionCookie?.path).toBe("/web/");
  expect(sessionCookie?.httpOnly).toBe(true);
  expect(sessionCookie?.sameSite).toBe("Lax");
  expect(sessionCookie?.secure).toBe(true);

  const proxyBoundary = await page.evaluate(async () => {
    const appResponse = await fetch("/web/_.data", {
      headers: { Accept: "text/x-script" },
    });
    const appBody = await appResponse.text();
    const fallbackResponse = await fetch("/web.data");
    const fallbackBody = await fallbackResponse.text();
    return {
      appStatus: appResponse.status,
      appBody,
      fallbackStatus: fallbackResponse.status,
      fallbackBody,
    };
  });
  expect(proxyBoundary.appStatus).toBe(200);
  expect(proxyBoundary.appBody).not.toContain("CADDY_FALLBACK");
  expect(proxyBoundary.fallbackStatus).toBe(200);
  expect(proxyBoundary.fallbackBody).toBe("CADDY_FALLBACK");

  await assertNoBrowserErrors();
});

test("E2E-03: expired server-side session can log in again without a blank page", async ({ page }, testInfo) => {
  const fixture = loadFixture(testInfo);
  const assertNoBrowserErrors = monitorBrowserErrors(page);

  await page.goto("login");
  await submitLogin(page, fixture);

  const cookies = await page.context().cookies();
  const sessionCookie = cookies.find((cookie) => cookie.name === "ocrweb_session");
  expect(sessionCookie).toBeDefined();

  const sessionHash = createHash("sha256").update(sessionCookie!.value, "utf8").digest("hex");
  const authDb = new DatabaseSync(fixture.authDatabasePath);
  try {
    const result = authDb.prepare(
      "UPDATE sessions SET expires_at=? WHERE session_hash=? AND revoked_at IS NULL",
    ).run(Math.floor(Date.now() / 1000) - 60, sessionHash);
    expect(Number(result.changes)).toBe(1);
  } finally {
    authDb.close();
  }

  await page.reload();
  await page.waitForURL("**/web/login");
  await expect(page.getByLabel("ログイントークン")).toBeVisible();

  await submitLogin(page, fixture, "enter");
  await expect(page.getByRole("heading", { name: "OCR 検索" })).toBeVisible();

  await assertNoBrowserErrors();
});
