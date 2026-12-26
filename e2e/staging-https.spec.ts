import { expect, test } from "@playwright/test";

const configuredBaseUrl = process.env.E2E_STAGING_BASE_URL;
const loginToken = process.env.E2E_STAGING_LOGIN_TOKEN;

test.use({ trace: "off", screenshot: "off" });

function getStagingBaseUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:") {
    throw new Error("E2E_STAGING_BASE_URL must use HTTPS.");
  }
  if (url.hostname === "ddns.s13e.net") {
    throw new Error("Refusing to run the staging smoke test against the production host.");
  }
  if (url.pathname === "/" || url.pathname === "") {
    url.pathname = "/web/";
  } else if (url.pathname === "/web") {
    url.pathname = "/web/";
  } else if (url.pathname !== "/web/") {
    throw new Error("E2E_STAGING_BASE_URL must point to the /web/ application base.");
  }
  return url.toString();
}

test("HTTPS staging smoke: login sets a Secure cookie and logout clears the session", async ({ browser }) => {
  test.skip(
    !configuredBaseUrl || !loginToken,
    "Set E2E_STAGING_BASE_URL and E2E_STAGING_LOGIN_TOKEN to run the opt-in HTTPS staging smoke test.",
  );
  const baseURL = getStagingBaseUrl(configuredBaseUrl!);
  const context = await browser.newContext({
    baseURL,
    ignoreHTTPSErrors: false,
  });
  const page = await context.newPage();
  const browserErrors: string[] = [];

  page.on("pageerror", (error) => browserErrors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(`console: ${message.text()}`);
  });
  page.on("response", (response) => {
    if (response.status() >= 400) {
      browserErrors.push(`HTTP ${response.status()}: ${response.request().method()} ${response.url()}`);
    }
  });

  try {
    await page.goto("login");
    await expect(page.getByRole("heading", { name: "BOOK-OCR Web UI" })).toBeVisible();

    const loginResponsePromise = page.waitForResponse((response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/web/login.data",
    );
    await page.getByLabel("ログイントークン").fill(loginToken!);
    await page.getByLabel("ログイントークン").press("Enter");

    const loginResponse = await loginResponsePromise;
    expect(loginResponse.status()).toBe(202);
    const redirectPayload = await loginResponse.text();
    expect(redirectPayload).toContain("redirect");
    await page.waitForURL("**/web/");
    await expect(page.getByRole("heading", { name: "OCR 検索" })).toBeVisible();

    const cookies = await context.cookies(baseURL);
    const sessionCookie = cookies.find((cookie) => cookie.name === "ocrweb_session");
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie?.secure).toBe(true);
    expect(sessionCookie?.httpOnly).toBe(true);
    expect(sessionCookie?.sameSite).toBe("Lax");
    expect(sessionCookie?.path).toBe("/web/");

    await page.getByRole("button", { name: "ログアウト" }).click();
    await page.waitForURL("**/web/login");
    await expect(page.getByRole("heading", { name: "BOOK-OCR Web UI" })).toBeVisible();
    expect((await context.cookies(baseURL)).some((cookie) => cookie.name === "ocrweb_session")).toBe(false);
    expect(browserErrors).toEqual([]);
  } finally {
    await context.close();
  }
});
