# Login redirect and Lazy Route Discovery investigation

## Status and scope

This document records the investigation that led to replacing PR #14 with PR #15, and the source-level analysis of the original blank-screen behavior.

There are two distinct concerns:

1. The original blank screen after login/session expiry: the index route is not available to the client router when it navigates from `/web/login` to the application root.
2. The PR #14 regression: changing the basename to `/web` changes root URL generation and causes a Single Fetch request to `/web.data`, which is outside the existing Caddy `/web` and `/web/*` matcher.

The source-level analysis below explains why the basename change in PR #14 could make the index route available, why retaining `/web/` with `routeDiscovery.mode = "lazy"` can leave it unavailable, and why `mode: "initial"` is the lower-risk way to make the full route manifest available without changing URL semantics.

## Deployment contract

The application is published at https://ddns.s13e.net/web/.

Caddy routes `/web` and `/web/*` to the Web UI process. Consequently, `/web/_.data` is routed to the Web UI, while `/web.data` does not match either path and falls through to the other handler. The routing configuration is intentional; it should not be broadened to accommodate an incorrectly generated URL.

The canonical public base and React Router basename are both `/web/`. The trailing slash is significant to URL generation for the application root and its Single Fetch requests.

## Observations from the PR #14 browser test

The browser test on PR #14 showed this sequence:

1. POST `/web/login.data` returned HTTP 202.
2. The response body was a React Router Single Fetch redirect payload containing `redirect: "/"` and `status: 302`.
3. The response did not contain an HTTP Location header. That is expected for this Single Fetch response format; it is not evidence that the redirect was omitted.
4. The client then requested GET `/web.data`, which returned 404 from the Caddy fallback. The Web UI Node process did not log this request.

This is consistent with the basename change made by PR #14:

- With basename `/web`, resolving the application root `/` produces `/web`.
- React Router Single Fetch appends `.data` when the target pathname does not end in a slash, producing `/web.data`.
- That path is outside the Caddy `/web` and `/web/*` matcher.

With the canonical basename `/web/`:

- Resolving `/` produces `/web/`.
- Single Fetch uses the `/_.data` suffix for a pathname ending in a slash, producing `/web/_.data`.
- That request remains under `/web/*` and is routed to the Web UI.

This regression is a consequence of changing the URL prefix contract. It is not a reason to change Caddy.

## React Router 8.5.3 source analysis

The relevant source is pinned to the version used by this project, React Router 8.5.3:

- [fog-of-war.ts: getPartialManifest, getPathsWithAncestors, and discovery patching](https://github.com/remix-run/react-router/blob/react-router%408.5.3/packages/react-router/lib/dom/ssr/fog-of-war.ts)
- [components.tsx: Scripts emits the partial manifest only when fog-of-war is enabled](https://github.com/remix-run/react-router/blob/react-router%408.5.3/packages/react-router/lib/dom/ssr/components.tsx)
- [router/utils.ts: stripBasename and route matching](https://github.com/remix-run/react-router/blob/react-router%408.5.3/packages/react-router/lib/router/utils.ts)
- [server.ts: manifest request matching and SSR handoff](https://github.com/remix-run/react-router/blob/react-router%408.5.3/packages/react-router/lib/server-runtime/server.ts)

### 1. What the initial lazy manifest contains

With SSR and `routeDiscovery.mode = "lazy"`, `Scripts` emits a reduced `window.__reactRouterManifest` using `getPartialManifest(manifest, router)`. The reduced manifest starts with the currently matched route IDs, then attempts to add route IDs for the current location's parent paths so that index/pathless routes are available when navigating back up the route hierarchy.

The important implementation detail is that `getPartialManifest` calls `router.match(path)` for the root path and each parent path. This is not an unconditional inclusion of the index route. Each candidate path must match through the router's configured route matcher, which applies the configured basename.

For a request under `/web/login`, the relevant parent candidate is `/web`. With basename `/web/`, `stripBasename("/web", "/web/")` returns null: the pathname does not start with the slash-terminated basename. Consequently, the parent-path match cannot contribute the index route to the partial manifest. The currently matched root/login branch is still present, but the index child is not.

This corrects the earlier claim in this document that the initial partial manifest necessarily includes the index route "as appropriate". It does not when the candidate parent path fails the basename check.

The same mechanism explains why PR #14's basename change was attractive: with basename `/web`, the candidate parent `/web` can be stripped to the application root and matched to the index route. That can make the index route part of the initial partial manifest. However, the change also changes URL generation and caused the observed `/web.data` regression. It fixes route matching by changing a different contract that must remain canonical.

### 2. Why the client can render a blank page without making a discovery request

The partial manifest includes the root route and the currently matched login route. It lacks the index child.

After the login action redirects to the application root, the client router attempts to match that location against the route tree it currently has. A pathless/root route can still match even though its index child is absent. Therefore this is not necessarily a complete "no route matched" case that triggers `patchRoutesOnNavigation`. The router can commit a match containing only the root route; the root component renders its `Outlet`, which has no index child to render. The visible result is a blank application area, with no follow-up route-discovery request.

This distinction is important: the absence of a manifest request after the POST does not disprove a route-discovery problem. If the partial route tree produces a parent-only match, the router has no reason to invoke the fallback discovery callback.

This mechanism is consistent with the reported browser observation: the login POST succeeds and returns its redirect payload, then no subsequent request occurs and the screen remains blank. The exact route match should still be verified against the built client manifest/runtime, but this is a concrete source-level explanation rather than a guess based only on the `/web` ancestor request.

### 3. What `mode: "initial"` changes

In 8.5.3, `isFogOfWarEnabled()` is true only when route discovery mode is `"lazy"` and SSR is enabled.

When mode is `"initial"`:

- fog-of-war discovery is not enabled;
- `Scripts` does not replace the client manifest with the reduced `getPartialManifest()` result;
- the client receives the complete route manifest from the initial document;
- the client router does not install the lazy `patchRoutesOnNavigation` discovery callback.

Thus, the index route is present before the login action runs. The redirect to the application root can match the index route directly. No later manifest request is needed, and no basename workaround is required.

This is a direct change to the mechanism implicated above. It is not a navigation workaround and does not alter the application's URL structure.

## Cost and side-effect assessment

The decision should distinguish route metadata from route module code.

### Initial manifest metadata

The manifest contains route metadata such as route IDs, parent relationships, module/import references, and loader/action flags. In lazy mode the initial document receives only the partial manifest; in initial mode it receives all route metadata.

This increases the initial document's manifest payload. It does not by itself mean every route component's JavaScript is downloaded and executed.

### Route module JavaScript

The 8.5.3 `Scripts` implementation still emits route module imports for the server-rendered matches. It does not turn every route module into an eagerly imported module merely because the manifest is complete. The build's route-module splitting remains in effect. Record and book route implementations should therefore remain eligible for on-demand loading when those routes are navigated to.

This distinction must be checked in the production browser Network panel, but it follows from the separation in the source between the manifest object and the `matches`-based route-module imports.

### Runtime discovery work and requests

Lazy mode also installs client-side discovery machinery: it scans rendered links/forms, observes DOM changes, batches paths, sends manifest requests, applies patches, and tracks discovered paths. Initial mode avoids this machinery for this application.

For this seven-route application, the route count is small:

- login
- logout
- search API
- search-status API
- index
- record detail
- book detail

There is no demonstrated scaling requirement that justifies the complexity of progressive discovery. The incremental metadata saved by lazy mode is correspondingly limited, while the discovery mechanism adds requests and a dependency on correct basename-aware matching.

### What has and has not been measured

No production build size comparison has been run as part of this investigation. It would be misleading to claim a measured byte cost or a quantified performance improvement.

The relevant measurable cost is the difference between the complete initial manifest and the partial initial manifest, not the size of all route JavaScript chunks. If desired, this can be measured from the generated HTML/manifest in the same production build, with compression both enabled and disabled. The browser Network panel should separately verify that record/book route chunks are not downloaded on the login page solely because mode is initial.

## Alternatives

| Approach | Correctness and trade-off | Assessment |
|---|---|---|
| Keep basename `/web/` and set `routeDiscovery: { mode: "initial" }` | Full manifest is available before login navigation; URL generation remains canonical; no lazy discovery dependency for this small route tree. Initial metadata payload is larger. | **Recommended** |
| Change basename to `/web` and keep lazy discovery | Allows the `/web` parent candidate to match and can expose the index route, but changes root URL generation and produced `/web.data`, which Caddy intentionally does not route to the Web UI. | Reject |
| Keep lazy mode and add custom application discovery | Requires application-specific discovery/recovery logic and careful treatment of index/pathless routes. It preserves progressive metadata loading but introduces code and another lifecycle to test. No current requirement justifies it. | Higher complexity without demonstrated benefit |
| Change Caddy to accept `/web.data` | Masks an incorrect URL generated by the altered basename and broadens deployment routing. It does not address why the route was absent. | Reject |
| Replace SPA submission/navigation with ordinary HTML form submission | Avoids the client-side route transition by changing application behavior rather than fixing route availability. | Reject |

## Recommendation

Use the supported framework setting:

```ts
export default {
  ssr: true,
  basename: APP_BASE_PATH,
  routeDiscovery: {
    mode: "initial",
  },
} satisfies Config;
```

Keep `APP_BASE_PATH = "/web/"` as the single canonical public base and React Router basename.

This recommendation is based on the actual 8.5.3 implementation, not merely on the fact that the option exists:

1. Lazy mode emits a partial manifest.
2. The partial-manifest parent-path inclusion is basename-sensitive.
3. The `/web` parent candidate does not match basename `/web/`, so the index route can be absent.
4. The root route can still match after redirect, leaving an empty outlet without triggering another discovery request.
5. Initial mode removes the partial-manifest restriction and makes the index route available from the beginning.
6. The application has only seven routes, and the full manifest does not imply eager loading of all route module JavaScript.

For this application, lazy discovery's small metadata saving does not justify retaining a failure-sensitive discovery path. `mode: "initial"` is a supported, lower-complexity configuration that better fits the current route tree.

## Verification required before merge

After setting `routeDiscovery: { mode: "initial" }` while retaining basename `/web/`, verify with a production build:

1. The initial `window.__reactRouterManifest.routes` contains all seven route IDs, including the index route.
2. Loading `/web/login` and submitting the login form still POSTs to `/web/login.data` and returns the expected 202 Single Fetch redirect payload.
3. The redirect to the application root completes and the index route renders; there is no blank screen.
4. No lazy manifest request is required for the login-to-index transition.
5. No `/web.data` request occurs. The canonical basename should continue to generate `/web/_.data` where a root Single Fetch request is needed.
6. The record and book route JavaScript chunks are not downloaded on the login page solely due to the complete manifest. Verify their chunks load when those routes are actually visited.
7. Compare the compressed initial document size before/after if a quantitative payload assessment is desired. Record the measured values rather than estimating them.

Separately reproduce the original expired-session scenario with a controlled short TTL. Confirm the complete sequence from an authenticated page, through the expired-session redirect, login submission, redirect response, and final rendered page.

## React Router 8.5.5 assessment

React Router 8.5.5 was released on 2026-12-16. It is worth evaluating as a routine patch update, but its release changes do not remove the basename-sensitive behavior described above.

The relevant 8.5.5 change, PR [#15937](https://github.com/remix-run/react-router/pull/15937), adds a matching-cost and batch-size threshold to manifest handling. When a sufficiently large batch exceeds the route-matching budget, the server sends the full route manifest and the client switches to initial discovery. For ordinary-sized batches, the server continues to match the requested paths individually. This application has a small route tree, so that fallback is not expected to apply to its normal discovery requests.

The 8.5.5 change concerning invalid sessions applies to React Router's in-memory session storage. This application manages authentication sessions through its own SQLite-backed SessionStore in `src/auth/session-store.ts`. That release note is not evidence that upgrading will fix this application's expired-session flow.

The dependency lockfile currently pins the React Router packages to 8.5.3. A coordinated update of `react-router`, `@react-router/dev`, `@react-router/node`, `@react-router/express`, and `@react-router/serve` to 8.5.5 can be evaluated separately as framework maintenance. It is not required to make the `mode: "initial"` configuration available.

## PR history and decision record

- PR #14 changed the basename from `/web/` to `/web` to address route discovery matching, but caused the `/web.data` URL regression.
- PR #15 retains the canonical `/web/` basename and documents the route-discovery issue and its recommended configuration-level solution.
- The earlier claim that the initial partial manifest necessarily includes the index route has been withdrawn. The source-level analysis above supersedes that claim.

PR #15 replaces [PR #14](https://github.com/studioddtonline/BOOK-OCR-WEB-UI/pull/14). Do not change Caddy routing, do not replace SPA navigation with ordinary HTML form submission, and do not change the canonical basename to accommodate lazy discovery.


## Test strategy redesign: browser-level regression coverage

### Why the existing test suite did not catch this

The current package test command is:

```json
"test": "tsx --test \"src/**/*.test.ts\""
```

These tests run under Node's test runner. They cover pure routing helpers and server-side modules, but they do not start the built React Router application in a browser, execute the login form's client-side Single Fetch transition, or assert that the expected page is actually rendered after navigation.

The current CI workflow runs typecheck, build, and this Node test command on Node 24 and 26. It has no browser test job.

The routing unit test verifies that `APP_BASE_PATH` is `/web/` and that the canonical redirect helper returns the expected string. That is useful, but it cannot verify that React Router's client runtime has the index route, that a redirect completes, or that the browser renders the destination route. The gap is therefore in test level and observability, not simply in the number of assertions in the existing unit test.

### Browser test runner decision

**Recommendation: add Playwright Test as a separate end-to-end test layer. Do not replace `node:test`, and do not introduce Vitest solely to test this regression.**

The candidates were evaluated against the actual requirement: run the production-built application, in a real browser, through the login/session lifecycle, observe browser errors and network requests, and assert rendered UI.

| Candidate | Strengths | Limitation for this regression | Decision |
|---|---|---|---|
| Vitest Browser Mode | Runs tests in a real browser; useful for browser-native component tests; can use Playwright or WebdriverIO as its browser provider. | Its primary model is browser-side unit/component testing through Vite. It does not by itself provide the clearest end-to-end harness for starting this project's built Node server, controlling a real HTTP session database, testing reverse-proxy routing, and tracing the complete user workflow. Vitest's own guidance says Browser Mode does not replace standalone E2E runners. | Do not adopt for this requirement. Reconsider only if browser component tests become a separate need. |
| Playwright Test | Purpose-built E2E runner; controls real browser contexts; supports Chromium, Firefox, and WebKit; web-first assertions wait for rendered conditions; can inspect requests/responses, console errors, uncaught page errors, screenshots, and traces. | Adds browser binaries and a separate test runner; tests need an isolated server/database fixture. | **Choose for system/E2E tests.** |
| Cypress E2E / Component Testing | Real-browser execution, mature interaction and component-testing workflows, useful interactive debugging. | Introduces a second testing ecosystem and its own app/test runner model. No existing Cypress code or need for its component-test workflow is present. | Not selected. |
| WebdriverIO | Real browsers and WebDriver-based execution; useful when remote WebDriver grids or browser vendors are a priority. | More setup than needed for a single local/CI Chromium E2E target; no existing WebDriver infrastructure. | Not selected. |

References:

- [Vitest Browser Mode](https://vitest.dev/guide/browser/): documents browser providers and explicitly recommends a standalone E2E runner in addition to Browser Mode.
- [Vitest: Browser Mode motivation and limitations](https://vitest.dev/guide/browser/why): explains the distinction between simulated DOM environments and native browsers, and notes that Browser Mode is not a drop-in replacement for standalone E2E testing.
- [Playwright: writing tests](https://playwright.dev/docs/writing-tests): documents real-browser test execution, automatic actionability checks, and retrying web-first assertions.
- [Playwright: network](https://playwright.dev/docs/network): documents observing and controlling browser HTTP traffic.
- [Playwright: Trace Viewer](https://playwright.dev/docs/trace-viewer-intro): documents inspection of actions, DOM snapshots, network, console, and screenshots from a failed test.

Vitest is not inherently unsuitable. It is simply not the best single tool for this specific system-level failure. Introducing Vitest Browser Mode and Playwright together now would add dependencies and maintenance without covering a gap that Playwright Test cannot cover.

### Target test layers

Keep the existing Node tests and add a distinct browser/system test suite.

| Layer | Runner | What it verifies | Runtime |
|---|---|---|---|
| Unit / server-module tests | Existing `node:test` via `tsx --test` | URL helper logic, config validation, auth/session stores, search request validation, record persistence, and other deterministic server logic | Node, no browser |
| Production browser E2E | Playwright Test | SSR document, hydration, route matching, login/logout, redirect handling, session expiry, rendered UI, JavaScript errors, and browser network behavior | Built app + isolated test DB + Chromium |
| Reverse-proxy contract test | Playwright Test through Caddy | Exact `/web` and `/web/*` routing behavior, and proof that invalid paths such as `/web.data` fall through rather than reaching the Web UI | Built app + test Caddyfile + test fallback upstream |
| Deployment smoke test | Playwright against a staging deployment | Actual Caddy configuration, HTTPS/Secure cookie behavior, production headers, and the deployed artifact | Staging only; never production user data |

The first browser test implementation should target Chromium. Once the suite is stable, Firefox and WebKit can be added as a scheduled or release-validation matrix. This is a browser engine coverage decision, not a reason to make every local test run substantially slower.

### Browser E2E environment

The browser suite must exercise the **production build**, not only the Vite development server. The failure involved the built React Router manifest, the production SSR handoff, Single Fetch, and the deployment path prefix.

The test harness should:

1. Run after `npm run build`.
2. Create a fresh temporary directory for each test run.
3. Create an isolated SQLite auth database and a minimal OCR database satisfying the application's schema/FTS contract. Do not point tests at the user's actual library database or `web.sqlite`.
4. Create a dedicated test login token in the temporary auth database using the application's token-store implementation.
5. Write a temporary test config and start the built server with `WEB_UI_CONFIG_PATH` pointing to that config.
6. Use a test-only HTTP origin with the application mounted at `/web/`. The test config may disable Japanese search so the UI and auth routes can be exercised without the production Japanese index or native extension. The test should not claim to validate Japanese search.
7. Stop the server and remove the temporary directory after the run, including on failure.
8. Keep the browser test command separate from `npm test`, for example `npm run test:e2e`, so the existing fast Node test loop remains fast.

The test server should use `NODE_ENV=production` and the built server entry. Do not use `react-router dev` as a substitute: that would not test the same generated assets and production handoff.

For the reverse-proxy contract test, start Caddy with a test-only Caddyfile that reproduces the production matcher semantics:

```caddyfile
@web path /web /web/*
handle @web {
    reverse_proxy 127.0.0.1:3100
}
handle {
    reverse_proxy 127.0.0.1:3001
}
```

The fallback upstream on port 3001 should be a test sentinel that returns a distinctive response and records the received path. This lets the test prove that valid application requests reach the Web UI and that `/web.data` would fall through. The test Caddyfile is a contract fixture; it must not silently become a replacement for or modify the user's production Caddy configuration.

If running Caddy in every CI job proves disproportionately expensive, the first increment can run the browser suite directly against the built server and add the Caddy contract test as a separate CI job. The deployment smoke test remains necessary to cover the actual external proxy configuration.

### Critical regression tests

The following tests are required before the routing fix is considered adequately covered.

#### E2E-01: unauthenticated access and login page

1. Open `/web/` in a fresh browser context without a session cookie.
2. Expect navigation to `/web/login`.
3. Assert the login heading, password input, and submit button are visible.
4. Assert the page has no uncaught JavaScript error.

This establishes the unauthenticated entry path and confirms the browser can render the login route.

#### E2E-02: successful login renders the index route

1. Open `/web/login`.
2. Enter the test login token and submit using the actual UI.
3. Observe the `POST /web/login.data` response. For the current Single Fetch implementation, expect the successful action response format (HTTP 202 with a redirect result in the response body); do not require an HTTP `Location` header.
4. Wait for the browser URL to become the canonical `/web/`.
5. Assert the destination UI is actually visible:
   - heading `OCR 検索`;
   - main search page container;
   - fieldset/legend `検索条件`;
   - search input labelled `検索語`;
   - search button labelled `検索`;
   - logout control.
6. Assert the document is not an empty shell and the expected page sentinel is visible.
7. Assert there are no uncaught page errors and no unexpected console errors.
8. Assert there is no request to `/web.data`.
9. Assert there is no lazy manifest-discovery request to `/web/__manifest` (or the configured manifest path with a `paths` query) when `routeDiscovery.mode` is `"initial"`.

The visible destination assertions are the key regression guard. A successful POST, a 202 response, a changed URL, a non-empty `<body>`, or the absence of a JavaScript exception is not sufficient by itself.

Do **not** assert that no network request occurs after the POST. A successful redirect/navigation may legitimately require a Single Fetch data request, such as `/web/_.data`. The test should distinguish ordinary route data loading from lazy route-manifest discovery and should reject only incorrect paths or unexpected failures.

#### E2E-03: expired server-side session followed by re-login

This is the highest-priority reproduction of the original incident.

1. Log in successfully and confirm E2E-02's rendered search page.
2. Read the HttpOnly session cookie through Playwright's browser-context cookie API. The test must not attempt to read it through page JavaScript.
3. In the isolated auth SQLite database, update the matching session row's `expires_at` to a timestamp in the past. Use the same SHA-256 digest convention as the session store. Do not wait for the configured minimum 300-second TTL.
4. Keep the browser cookie intact. This models the important condition: the browser still sends a cookie that the server considers expired.
5. Reload the protected application URL.
6. Expect the server to reject the stale session and redirect to `/web/login`.
7. Submit the valid login token again.
8. Assert the browser reaches `/web/` and the complete search page is rendered, using the same visible assertions as E2E-02.
9. Assert no `/web.data` request, no unexpected manifest discovery request, and no uncaught page error.

This test makes the long-idle condition deterministic and repeatable without sleeping for five minutes or waiting for days. It tests server-side expiry, not merely removal of a browser cookie.

#### E2E-04: logout and protected-route guard

1. Log in.
2. Use the visible logout control.
3. Expect the browser to reach `/web/login`.
4. Confirm the session cookie is cleared.
5. Open `/web/` and a protected detail URL directly.
6. Expect unauthenticated requests to return to the login route rather than render protected content.

This guards the inverse transition and catches cookie-path regressions.

#### E2E-05: canonical path and proxy boundary

Run through the test Caddy proxy:

- `/web` canonicalizes to `/web/` without creating a doubled `/web/web` path.
- `/web/login` and `/web/login.data` reach the Web UI.
- `/web/_.data` reaches the Web UI.
- No application flow generates `/web.data`.
- A deliberate request to `/web.data` reaches the fallback sentinel, proving the test fixture reproduces the current routing boundary.
- Cookie path remains `/web/`.

The test must not broaden the matcher to make `/web.data` succeed. The purpose is to protect the canonical URL contract.

### White-screen detection rules

Every browser E2E test should collect the following diagnostics:

- uncaught `pageerror` events;
- browser console messages of type `error`;
- failed requests;
- HTTP error responses for same-origin document, script, stylesheet, fetch, and XHR requests;
- full request URLs and response status codes;
- final URL and page title;
- screenshot and Playwright trace on failure.

The test should fail immediately on an uncaught page exception. Console errors and failed requests should also fail unless explicitly allow-listed with a comment explaining why the error is expected. Avoid broad allow-lists such as "ignore all 404s".

For the white-screen-specific assertion, use semantic UI locators and web-first visibility assertions. Do not use a fixed sleep. Do not use `networkidle` as the sole readiness condition: background requests and polling can make it unreliable, while a quiet network does not prove the correct route rendered.

A shared assertion helper should define the minimum viable authenticated page. For this app that is the visible `OCR 検索` heading plus the `検索条件` group and the `検索語` input. If the root route renders only an empty `Outlet`, the test must fail even if the document has a title and no JavaScript exception.

On failure, retain the Playwright trace and screenshot as CI artifacts. The trace should make it possible to inspect the exact action, DOM before/after, request sequence, response bodies, and console state without asking the user to reproduce the issue manually.

### CI integration

Add a separate browser-test job rather than making the existing unit-test job install a browser.

Suggested job flow:

1. Checkout and install the locked dependencies with `npm ci`.
2. Run typecheck and production build.
3. Install the pinned Playwright Chromium browser and required OS dependencies.
4. Run `npm run test:e2e`.
5. Upload the Playwright HTML report, trace files, and screenshots when the job fails.

The browser job should use the same Node versions supported by the project, but initially one Chromium run per Node version is sufficient. Browser engine expansion can be a later matrix after the suite is stable.

Do not make the test suite depend on a production token, production OCR database, home-network access, or the real `ddns.s13e.net` service. The staging smoke test may validate the external deployment after CI, but it must use a dedicated test account and non-production data.

### Acceptance criteria for the route-discovery fix

The fix is not complete merely because `routeDiscovery.mode` is configured as `"initial"` or because the login POST succeeds.

The change is ready for review when:

1. The production browser E2E tests pass for fresh login and expired-session re-login.
2. The search page's key controls are visibly rendered after each transition.
3. The test records no uncaught browser errors or unexpected failed application requests.
4. The browser never requests `/web.data`.
5. The initial-mode test does not issue a lazy manifest-discovery request.
6. The reverse-proxy contract test confirms that `/web/_.data` reaches the Web UI and `/web.data` does not.
7. The existing Node test suite, typecheck, and production build still pass.
8. CI preserves enough artifacts to diagnose a future blank-screen failure.

### Implementation boundary

This section is a test design and runner decision, not an implementation commit. No dependency has been added, no package scripts or CI workflow have been changed, and no application code has been modified as part of this test redesign.

The next implementation increment should be deliberately small:

1. Add the Playwright Test dependency and configuration.
2. Add the isolated production-server fixture and E2E-01 through E2E-03 first. These directly cover the incident.
3. Add the Caddy contract test and E2E-04/05 once the initial browser harness is stable.
4. Add CI artifact retention and browser execution.
5. Only then consider whether component-level Browser Mode tests provide enough additional value to justify Vitest.


## Follow-up source audit: making the browser harness executable

This section records a source-level audit performed after the initial test strategy was written. It narrows the fixture requirements and corrects details that were previously only proposed at a high level.

### Current application configuration is not yet changed

The current `react-router.config.ts` still contains only:

```ts
export default {
  ssr: true,
  basename: APP_BASE_PATH,
} satisfies Config;
```

It does **not** yet set `routeDiscovery: { mode: "initial" }`. The recommendation above remains a proposed application change, not an implemented fix. The current `package.json` also has no Playwright dependency or `test:e2e` script. The CI workflow still has only its existing Node 24/26 matrix job.

This distinction matters when reading future test results: a test run against the current branch will exercise lazy discovery unless the configuration change is made in a separate implementation step.

### What the authenticated page actually initializes

The authenticated index route is `app/routes/home.tsx`. Its loader calls `getRuntime()` before checking the session. `getRuntime()` calls `getAuthRuntime()`, opens the OCR database through `openOcrDatabase()`, and constructs `OcrSearch`.

The OCR database validation in `src/db.ts` is stricter than merely checking that a SQLite file can be opened. It requires:

- `source_images` with `id`, `file_path`, `file_name`, `ocr_text`, and `reviewed`;
- `books` with `id`, `title`, `title_yomi`, `author`, `author_yomi`, `publisher`, `pub_year`, `volume`, and `memo`;
- `pages` with `id`, `source_image_id`, `book_id`, `page_no`, and `note`;
- an external-content FTS5 `images_fts` table using the trigram tokenizer and `source_images(id)`;
- the three expected insert, delete, and OCR-text-update triggers, with the expected FTS maintenance statements.

Therefore, the E2E fixture must create this minimal compatible schema and trigger set. An empty file, or tables without the FTS definition and triggers, will fail before the search page can render. The fixture should contain no real library records; zero-row tables are sufficient for the login/rendering regression.

The Japanese index and native extension are optional for this specific test harness. Set `japaneseSearch.enabled` to `false` and omit the Japanese index/extension paths. This avoids depending on the production Japanese index or native extension while preserving the real production route, authentication, OCR DB validation, and standard `OcrSearch` initialization. The resulting UI should show its Japanese-search-unavailable notice. This harness must not claim to test Japanese search or the search API's successful Japanese behavior.

### Exact page assertions from the current components

The authenticated page's visible UI is rendered by `app/components/search-builder.tsx`:

- the page heading is exactly `OCR 検索`;
- the root fieldset legend is exactly `検索条件`;
- the search input has `aria-label="検索語"`;
- the search button's accessible name is `検索`;
- the logout button's accessible name is `ログアウト`.

The root route component in `app/root.tsx` renders only `<Outlet />`. This confirms why a root-only match with no index child can produce a visually empty application area: the root itself provides no fallback page content. The E2E helper should use these real accessible names rather than inventing a generic container selector or relying on a non-empty body.

The login page's actual accessible controls are a password input labelled `ログイントークン` and a submit button labelled `ログイン`. E2E-01 and E2E-02 should use these labels.

### Test server configuration and origin requirements

The production server entrypoint is `scripts/start.mjs`. It:

- reads the config path from `WEB_UI_CONFIG_PATH` (or the default config path);
- loads the built server module from `build/server/index.js`;
- serves the built client assets;
- binds to `config.server.host` and `config.server.port`.

The application runtime independently reads the same `WEB_UI_CONFIG_PATH` through `loadConfig()`. The test must therefore start the process with one absolute temporary config path and use the repository root as its working directory so both the config and `build/server/index.js` resolve as expected.

The login action calls `assertSameOrigin()`. It compares the request's `Origin` header with the origin in `server.publicBaseUrl`. A local HTTP browser test cannot simply use an arbitrary base URL while leaving the production HTTPS public URL in the test config: the login action would correctly reject that cross-origin mismatch.

For the direct-to-app local E2E harness, use a loopback HTTP origin and configure both values consistently, for example:

- browser origin: `http://127.0.0.1:<test-port>`;
- `server.publicBaseUrl`: `http://127.0.0.1:<test-port>/web/`;
- `server.cookieSecure`: `false`;
- `server.host`: `127.0.0.1`;
- `server.port`: the same allocated test port.

The config validator permits HTTP when `cookieSecure` is false. This is a test-only setting; it does not change the production HTTPS/Secure-cookie requirement. The test should still assert that the cookie has `Path=/web/`, `HttpOnly`, and `SameSite=Lax`, and should assert `Secure` only in the HTTPS proxy/staging test where that property is expected.

The port must be allocated before writing the config because the configured public origin is used by the login Origin check. Avoid running multiple copies of the same server on one fixed port. A harness can reserve a free loopback port, release the reservation, write the config, then start the app; alternatively, assign isolated ports per worker and disable parallel workers for the first implementation. The former has a small bind-race window, so startup must fail clearly if the port is claimed before the app binds.

### Deterministic fixture construction

The source supports the following fixture sequence:

1. Create a unique temporary directory with restrictive permissions.
2. Create the auth DB by instantiating `LoginTokenStore` and `SessionStore` against the same temporary auth DB path. These stores create their own tables and indexes.
3. Create one dedicated test login token through `LoginTokenStore.create()`; retain the returned plaintext token only in the test process.
4. Create the zero-row OCR DB with the exact tables, FTS5 definition, and triggers required by `openOcrDatabase()`.
5. Write a temporary config with separate absolute OCR and auth DB paths, the loopback origin/port settings above, ordinary search limits, and Japanese search disabled.
6. Spawn `node scripts/start.mjs` with `NODE_ENV=production` and `WEB_UI_CONFIG_PATH` set to the temporary config path. Keep the process working directory at the repository root.
7. Wait for an actual HTTP readiness condition at the app's login route; do not use an arbitrary fixed sleep.
8. Run Playwright against that origin, then stop the server and remove the temporary directory even if a test fails.

This should be implemented as one explicit harness lifecycle (fixture creation, server start/readiness, Playwright run, server shutdown, cleanup). Do not depend on an assumed ordering between Playwright's `globalSetup` and `webServer` lifecycle hooks. A small orchestrator that creates the fixture and starts the app before invoking the Playwright CLI is one viable design; a different design is acceptable if its startup ordering and cleanup are explicit and tested.

The app's runtime opens the SQLite auth DB and keeps connections alive. For E2E-03, update the session row using a second SQLite connection only after login has completed and no fixture transaction is open. The session store hashes the cookie value with SHA-256 and stores only the hexadecimal digest in `sessions.session_hash`. The test can therefore compute that digest in Node, update the matching row's `expires_at` to a past Unix timestamp, and close the writer connection. Keep the browser cookie unchanged. This is a controlled server-side expiry, not a browser-side cookie deletion.

### CI baseline correction and proposed split

The current `.github/workflows/ci.yml` uses `npm install`, not `npm ci`. The prior CI proposal's `npm ci` step describes the desired reproducible install for the new test job, not the current baseline. When implementing the CI change, prefer `npm ci` for the lockfile-based install and consider migrating the existing job to `npm ci` at the same time so both jobs follow the same dependency-resolution contract.

The existing job already runs typecheck, production build, and Node tests on Node 24 and 26. Keep that compatibility matrix. The first Playwright job can run on Node 24 only, after the build, to avoid duplicating the relatively expensive browser installation and E2E execution on both Node versions. This is sufficient initially because the existing matrix continues to exercise build/type/test compatibility on both supported Node majors. Expand the browser matrix only if a Node-version-specific browser runtime issue is observed or becomes a release requirement.

### Additional route-discovery evidence and scope

The current React Router documentation continues to define `routeDiscovery.mode: "initial"` as the supported way to include all route metadata in the initial manifest, while the default SSR behavior is lazy discovery. The route manifest contains route metadata, not the route module implementations; route modules and their assets are loaded separately as required. This supports the earlier distinction between increasing initial manifest metadata and eagerly downloading every route component.

There is also a public React Router discussion describing a closely similar symptom: a login redirect leaves the root `Outlet` empty without a visible JavaScript error, and setting `routeDiscovery: { mode: "initial" }` resolves it. This is useful corroborating context, but it is a report from another application and framework version; it is not proof of this application's exact root cause. The root-cause argument for this project remains the pinned-version source analysis and must be confirmed by the production browser test.

References:
- [React Router route discovery configuration](https://reactrouter.com/api/framework-conventions/react-router.config.ts)
- [React Router Lazy Route Discovery explanation](https://reactrouter.com/explanation/lazy-route-discovery)
- [Related report: login redirect leaves nested Outlet empty](https://github.com/remix-run/react-router/discussions/13790)

### Updated implementation order

The source audit changes the implementation order slightly. Before writing the browser assertions, first build and validate the minimal OCR DB fixture against the application's real `openOcrDatabase()` checks. Then implement the direct production-server E2E harness and E2E-01 through E2E-03. Only after those pass should the Caddy contract fixture and staging smoke test be added.

No application configuration, application source, package manifest, lockfile, CI workflow, or test code has been changed by this follow-up audit. The findings in this section are documentation and implementation planning only.


## Follow-up: should the browser E2E mock the OCR database?

This question was revisited after reviewing the current route and runtime code. The earlier statement that a zero-row OCR SQLite fixture is required was too categorical: it is required by the current production runtime path, but it is not an inherent requirement of login/navigation tests. A mock is conceptually valid if the application exposes a clean dependency boundary that allows the browser-tested server to run without initializing OCR search.

### Actual dependency path in the current implementation

The current home route loader does not only depend on authentication:

1. `app/routes/home.tsx` calls `getRuntime()`.
2. `getRuntime()` in `src/runtime.server.ts` calls `getAuthRuntime()`, then unconditionally calls `openOcrDatabase()`.
3. It then constructs `OcrSearch` over that database, even when Japanese search is disabled.
4. The home loader reads `runtime.search.getJapaneseStatus()` to populate the initial Japanese-search availability shown by the search UI.

Therefore, a browser E2E that starts the actual production build and exercises the real home route currently needs an OCR DB that passes `openOcrDatabase()`. Playwright's browser-side request interception cannot mock this in-process server dependency: the database is opened during server-side route loading, before the browser receives the page. The existing `getAuthRuntime()` / `getRuntime()` split does not solve this because the home loader currently chooses the latter.

### Options considered

| Option | What it tests / costs | Assessment |
|---|---|---|
| Mock OCR DB or `OcrSearch` inside the production server | Would require an explicit server-side injection seam or a separate test server composition. A Playwright browser route mock alone cannot replace the server module. A test-only environment switch in production runtime would add a dangerous bypass path. | Do not add a test-only production bypass solely for this test. Reconsider if a general dependency-injection boundary is justified independently. |
| Use a minimal real, zero-row SQLite DB | Exercises the actual startup path, schema validation, FTS contract, and real `OcrSearch` construction, without production data, Japanese index, native extension, or search corpus. | **Use for the initial production-server E2E harness.** It is a small deterministic integration fixture, not a copy of the production database. |
| Refactor the home route so it needs only auth/config and receives search availability separately | Could let login/navigation E2E run without opening OCR DB. However, it changes how initial search availability is obtained/rendered and must preserve the current status semantics. It is an application architecture change, not merely a test fixture improvement. | Keep as a possible independent refactor; do not make it a prerequisite for the login redirect regression test. |
| Mock only the browser-facing search API | Does not remove the current server-side `getRuntime()` call from the home loader. It can be useful for later interaction tests after the page is rendered. | Insufficient for the current loader dependency. |

### Why the minimal SQLite fixture is sustainable in this case

The fixture does not need to reproduce the production OCR data model in full or contain any real records. It needs only the contract explicitly checked by `openOcrDatabase()`: the required columns on `source_images`, `books`, and `pages`; the external-content FTS5 trigram table; and its three synchronization triggers. Japanese search remains disabled, so the harness does not need the Japanese index or native extension. The existing `src/db.test.ts` already constructs this same minimal schema to test the database contract.

To avoid schema drift, do not maintain a second, independently copied schema definition in the E2E harness. Extract the minimal schema builder into a shared test-support module and use it from both `src/db.test.ts` and the E2E fixture. Keep it test-only; do not make production startup create or migrate this database. The fixture should be created from scratch in a per-run temporary directory and deleted during teardown.

This approach deliberately keeps two kinds of test distinct:

- Login/session/navigation E2E uses an empty but real SQLite database because the current production home loader initializes the real runtime. It validates the integrated production startup path without depending on production data.
- Database contract and search behavior tests remain separate. The E2E fixture does not claim to validate Japanese search, OCR ranking, real corpus performance, or the production database's contents.

### Decision and conditions for revisiting

For the first Playwright production-build E2E, retain the minimal real SQLite fixture, but change the implementation plan to share its schema builder with `src/db.test.ts`. Do not build a large fixture, seed representative OCR records, copy a production DB, or install Japanese search assets for login/navigation tests.

If a future application refactor cleanly separates the home route's authentication/rendering requirements from OCR runtime initialization, revise the E2E harness to inject or stub the search-status dependency through that real architectural boundary. Such a refactor should have its own acceptance criteria and tests for the Japanese-search status lifecycle; it should not be introduced as an opaque test-only flag.

This follow-up supersedes the earlier unqualified wording that the browser E2E "requires" an OCR DB. The precise conclusion is: **the current production route/runtime coupling requires a valid minimal OCR DB for an unmodified production-server E2E; a mock is viable only after introducing a clean server-side seam, and the present code has no such seam.**


## Follow-up: architecture boundary versus a shared SQLite test fixture

The current implementation was reviewed further to decide whether to refactor the home loader/runtime boundary before adding Playwright.

### What the current route dependencies actually imply

The home loader calls `getRuntime()` even when Japanese search is disabled. This initializes both the OCR SQLite connection and `OcrSearch`, then reads `getJapaneseStatus()`. However, the UI's Japanese-status polling effect runs only while the initial status is `initializing` or `recovering`; when Japanese search is disabled, the status is immediately `unavailable` and no polling request is needed.

The search-status API also calls `getRuntime()` inside its availability callback. The callback is evaluated for an authorized request. The search action obtains the search runtime after validating the request and query. Thus the OCR runtime is needed for actual search and for status checks while Japanese search is starting/recovering, but not inherently for authentication itself or for rendering a page whose Japanese-search status is already known to be disabled.

This reveals a possible seam that the previous assessment did not fully articulate: for a test configuration with Japanese search disabled, the home loader could derive the known `unavailable` status from `AuthRuntime.config` and avoid opening the OCR database. A broader lazy initialization design could also defer OCR runtime construction until a search/status operation actually needs it.

### Refactor options

| Option | Scope | Benefits | Costs / risks |
|---|---|---|---|
| Keep current route/runtime behavior and share a minimal SQLite fixture | Test-support-only change | Exercises the actual production home-loader and runtime path. No application behavior changes. Existing DB contract fixture can be reused rather than duplicated. | Browser harness still needs Node SQLite and a valid FTS5 build. |
| Small home-loader split for the known-disabled configuration | Application change: use `getAuthRuntime()` for auth/config; call `getRuntime()` only when Japanese search is enabled and its actual status is needed | With Japanese search disabled, the page can render its explicit unavailable state without OCR DB initialization. This is a legitimate behavior improvement for a configuration where search is intentionally unavailable. | Creates two loader paths; must test enabled and disabled status semantics. It does not eliminate the OCR DB requirement for search or for enabled-status initialization. |
| General lazy search-runtime initialization | Application/runtime change: keep auth runtime independent and construct OCR runtime only when a search or readiness operation requests it | Stronger separation of authentication and search availability; can reduce coupling between SSR/login and OCR DB startup failures. | Requires careful handling of initializing/recovering/unavailable states, first-request initialization, concurrent requests, startup failures, shutdown, and retry behavior. More than needed for this redirect regression. |
| Inject a fake `Runtime` into the production server for E2E | Test-specific dependency injection or environment branch | Can remove DB from this E2E entirely. | Adds a test-only production composition path and risks validating behavior that differs from deployment. Not recommended. |

### Decision

**Do not undertake a general runtime refactor solely to avoid a tiny E2E database fixture.** The regression under investigation concerns the production client router's manifest and login redirect. The safest first E2E is to exercise the same production route/runtime path with a zero-row SQLite database.

However, the small disabled-configuration seam is real and may be worthwhile independently: if `japaneseSearch.enabled === false`, the home loader already knows the Japanese search state without consulting `OcrSearch`. Avoiding OCR DB initialization in that case would make the page's behavior more consistent with the declared disabled state. This is an optional application improvement, not a prerequisite for Playwright and not yet approved for implementation.

For sustainable fixture maintenance, extract the existing `createSchema()` helper from `src/db.test.ts` into a test-only module (for example `src/test-support/ocr-database.ts`) and reuse it from both the DB unit test and the Playwright server fixture. The E2E fixture should create a fresh file in its temporary directory and remove it at teardown. It must not seed production records or pretend to test OCR ranking or Japanese search.

### Consequences for the test plan

- Keep E2E-01 through E2E-03 focused on the production browser route transition and rendered UI.
- Initially use the shared minimal SQLite fixture to avoid changing application code before the regression is covered.
- Add a separate test for the disabled Japanese-search UI state if the small home-loader split is later accepted.
- Keep actual OCR DB schema/FTS validation in `src/db.test.ts`; keep OCR search behavior in the OCR-SEARCH test suite. The browser fixture only proves that the integrated server can start and render the authenticated page.
- Do not add a mock `OcrSearch` implementation or a test-only runtime bypass.

This decision supersedes any implication that the home loader has no possible separation seam. A seam exists for the known-disabled state, but the evidence does not justify a broader runtime redesign as a prerequisite to the browser regression suite.


## Implementation record: initial route manifest and browser E2E harness

The first implementation slice has now been added to this branch. This section records the changes and the verification boundary; it does not claim that the tests have passed.

### Application configuration

`react-router.config.ts` now sets:

```ts
routeDiscovery: {
  mode: "initial",
},
```

The canonical `APP_BASE_PATH` remains unchanged. It is still `/web/`. No Caddy routing, login form, redirect destination, or SPA navigation behavior was changed.

This applies the source-level recommendation above: the complete route manifest is present from the initial document, rather than relying on the basename-sensitive lazy partial-manifest path. The browser E2E must still demonstrate that the login redirect renders the destination correctly.

### Shared minimal OCR database fixture

The schema builder previously local to `src/db.test.ts` was extracted to `src/test-support/ocr-database.ts` as `createOcrDatabase()`.

- The existing database contract tests now call the shared helper.
- The helper retains the exact three tables, FTS5 external-content trigram table, and insert/delete/update synchronization triggers.
- The missing-update-trigger negative test remains supported through the `omitUpdateTrigger` option.
- The browser fixture creates a new, empty database in a per-run OS temporary directory. It does not copy production data, seed OCR records, or enable Japanese search.

This prevents the browser harness from maintaining a second copy of the schema definition.

### Playwright harness

The branch now includes:

- `@playwright/test` pinned to `1.66.1`, with its `playwright` and `playwright-core` dependencies recorded in `package-lock.json`.
- `playwright.config.ts`, with one Chromium worker, a local base URL under `/web/`, retained traces on failure, screenshots on failure, and an HTML report.
- `scripts/e2e-server.mjs`, which creates the temporary OCR DB, creates a dedicated login token through the real `LoginTokenStore`, writes a test-only config, and launches `scripts/start.mjs` against the production build.
- The server harness runs with `NODE_ENV=production`; it does not use the Vite development server.
- The server harness removes its temporary fixture directory when the app process exits.
- The loopback test config uses `http://127.0.0.1:3187/web/` and `cookieSecure: false` so the browser can exercise the real Origin check and session cookie without TLS. This is test-only and does not change production's HTTPS/Secure-cookie configuration.
- The initial suite is serialized on port 3187 (`workers: 1`, `reuseExistingServer: false`). A port collision should fail the E2E startup rather than attach to an unrelated server.

### Browser scenarios implemented

`e2e/login-session.spec.ts` currently contains:

1. **E2E-01 — unauthenticated root navigation:** open `/web/`, follow the redirect to `/web/login`, and assert that the login heading and token input are visible.
2. **E2E-02 — successful SPA login:** submit the real login form, assert the `POST /web/login.data` response is HTTP 202 with a Single Fetch redirect payload, then assert that the URL becomes `/web/` and the authenticated search UI is visible. It also checks the session cookie's `Path=/web/`, `HttpOnly`, and `SameSite=Lax` attributes, and rejects a `/web.data` request or lazy manifest-discovery request.
3. **E2E-03 — deterministic expired-session recovery:** after login, obtain the HttpOnly cookie through Playwright's browser-context API, hash its value using the same SHA-256 convention as `SessionStore`, and set the matching row's expiry in the isolated auth DB to a past timestamp. The browser cookie is retained. Reloading must return to the login page; submitting the valid token again with Enter (matching the reported user interaction) must render the search page.

Each scenario records uncaught page errors, console errors, same-origin HTTP error responses (4xx/5xx), and non-aborted failed requests. A successful test requires these collections to remain empty. The authenticated-page assertion is semantic: `OCR 検索`, `検索条件`, the `検索語` input, and the `検索` and `ログアウト` controls must be visible. A root-only empty `Outlet` therefore cannot pass.

### CI changes

The existing Node 24/26 job now uses `npm ci` rather than `npm install`, then retains its typecheck, production build, and Node test steps.

A separate Node 24 Chromium job:

1. runs `npm ci`;
2. builds the production app;
3. installs Chromium and its Linux dependencies with `npx playwright install --with-deps chromium`;
4. runs `npm run test:e2e`;
5. uploads `test-results/` if the job fails.

This keeps browser installation and E2E runtime out of the Node 26 matrix while retaining build/type/test compatibility checks on both supported Node versions.

### Current verification status and remaining work

No local build, Node test, Playwright test, or browser run has been executed by the assistant. The repository owner runs local npm commands. Local verification is: `npm ci`, install Chromium with `npx playwright install chromium` (or `npx playwright install --with-deps chromium` when Linux system dependencies are missing), run `npm run build`, then `npm test` and `npm run test:e2e`. CI independently executes the production-build browser path.

The current browser suite tests the Web UI directly over loopback. It does **not yet** include the separate Caddy path-boundary fixture (`/web/_.data` versus `/web.data`) or an HTTPS staging smoke test. Those remain follow-up coverage after E2E-01 through E2E-03 are verified. The suite also does not claim to test OCR ranking, Japanese indexing, or successful search execution.

No production config, production database, production token, public DDNS URL, or home-network route is used by this harness.


### First CI execution and harness correction

The first GitHub Actions run on commit `d28df07` produced:

- Node 24: success (install, typecheck, production build, Node tests).
- Node 26: success (install, typecheck, production build, Node tests).
- Chromium E2E: failed before executing E2E-01.

The failure was a harness state-transfer defect, not an application/browser failure: the test worker did not inherit a `process.env` mutation made while loading `playwright.config.ts`. The worker therefore attempted to read an undefined fixture-state path and reported ENOENT for the temporary `fixture.json`.

The correction is to pass the fixture-state path through Playwright's project/config metadata and read it from each test's `TestInfo.config.metadata`. The E2E server continues to write the fixture JSON at the same path. All scenarios now load their fixture state explicitly; no environment-variable mutation is relied upon for worker communication.

The failed run's build and unit-test jobs passed, but no browser scenario was executed. The corrected branch commit triggers a fresh CI run; its result is pending. No application failure conclusion can be drawn from the first run.

## Verification update: local browser run and corrected CI

The repository owner completed the documented local validation on 2026-12-26:

- `npm ci`: completed; 174 packages installed; audit reported 0 vulnerabilities.
- `npx playwright install chromium`: Chromium and its required Playwright browser assets downloaded successfully.
- `npm run build`: passed, including typecheck, client build, and server build.
- `npm test`: passed, 46 tests, 0 failures.
- `npm run test:e2e`: passed, all three Chromium scenarios.

The local E2E server log confirms the expired-session recovery path made the expected requests:

```text
GET /web/login 200
POST /web/login.data 202
GET /web/_.data 200
```

The three passing browser scenarios are E2E-01 unauthenticated navigation, E2E-02 successful SPA login, and E2E-03 deterministic expired-session recovery with token submission by Enter. The authenticated search page assertions passed after each successful login. This provides local production-build browser coverage of the route transition and the reported re-login interaction.

The corrected GitHub Actions run for commit `98bfa21f962b90790f1324fc2456d7444962a4fa`, run [51899148297](https://github.com/studioddtonline/BOOK-OCR-WEB-UI/actions/runs/51899148297), completed successfully:

- `browser-e2e`: success.
- `test (24)`: success.
- `test (26)`: success.

This supersedes the preceding note that the corrected run was pending. The first CI failure remains documented as a Playwright fixture-state transfer defect; the subsequent run validates the correction.

### Verification boundary

The current evidence demonstrates that the deterministic expired-session scenario passes in the isolated local production-build harness and in CI. It does not yet prove that the original intermittent production symptom is impossible, nor does it exercise the production Caddy/HTTPS path. The separate Caddy path-boundary fixture and HTTPS staging smoke test remain outstanding. Before merge, the remaining deployment-level verification should confirm that `/web/_.data` reaches the Web UI and that the real HTTPS/Secure-cookie deployment completes the same login/re-login flow. No production Caddy configuration or production database was changed for these tests.

## Follow-up implementation: Caddy path boundary and HTTPS proxy coverage

The next test slice has been added to PR #15. It extends the production-build browser harness so browser traffic passes through an isolated Caddy instance instead of connecting directly to the Web UI server.

### Test-only Caddy topology

`e2e/fixtures/Caddyfile` reproduces the production path matcher exactly:

```caddyfile
@web path /web /web/*
handle @web {
    reverse_proxy 127.0.0.1:3187
}
handle {
    respond "CADDY_FALLBACK" 200
}
```

The fallback response is a test sentinel in place of the production MCP upstream. This makes the path boundary observable without starting, contacting, or modifying the MCP server.

The fixture exposes:
- HTTP `127.0.0.1:3189` only as a Playwright readiness endpoint.
- HTTPS `localhost:3188` for all browser traffic, using Caddy's internal test CA.

The browser suite therefore uses the same Caddy matcher over HTTPS. The Web UI server remains on loopback HTTP, as in the real reverse-proxy topology. Its test configuration declares the external origin as `https://localhost:3188/web/` and enables `cookieSecure`; the login action must consequently issue a Secure session cookie.

`scripts/e2e-caddy.mjs` starts a locally installed Caddy binary when available. If it is not on PATH, it falls back to the pinned `caddy:2.10.2-alpine` Docker image using host networking. Caddy's data/config directories are isolated under a temporary directory and removed when the process exits. The test does not read or modify the host's production Caddyfile, certificates, or Caddy data directory.

### Browser assertions added

The existing login E2E now runs through the HTTPS Caddy listener. In addition to the existing SPA navigation and expired-session assertions, E2E-02 verifies:

1. The session cookie has `Path=/web/`, `HttpOnly`, `SameSite=Lax`, and `Secure`.
2. An authenticated request to `/web/_.data` is proxied to the Web UI and does not receive the fallback sentinel.
3. A request to `/web.data` receives the fallback sentinel, proving that it does not match the Web UI route.
4. No browser request is generated for `/web.data` during normal login navigation.

This tests the exact path distinction that regressed when the basename was temporarily changed to `/web`, while leaving the production Caddy configuration untouched.

### Opt-in real HTTPS staging smoke test

A separate `e2e/staging-https.spec.ts` and `npm run test:e2e:staging` command have been added. The test is skipped unless both environment variables are explicitly supplied:

- `E2E_STAGING_BASE_URL`: the HTTPS staging application base, ending in `/web/` (or the staging origin, in which case `/web/` is appended).
- `E2E_STAGING_LOGIN_TOKEN`: a dedicated staging-only login token.

When enabled, it uses normal certificate validation (unlike the local internal-CA fixture), submits the token through the browser, verifies the final search page and Secure/HttpOnly/SameSite cookie attributes, then logs out and verifies the session cookie is cleared. It explicitly refuses the known production hostname `ddns.s13e.net`. Tracing and screenshots are disabled for this test so the supplied token is not captured in failure artifacts.

Example invocation after a separate staging deployment is available:

```sh
export E2E_STAGING_BASE_URL='https://<staging-host>/web/'
read -rsp 'Staging test token: ' E2E_STAGING_LOGIN_TOKEN
export E2E_STAGING_LOGIN_TOKEN
printf '\\n'
npm run test:e2e:staging
unset E2E_STAGING_LOGIN_TOKEN
```

Use a dedicated, revocable staging token. Do not point this test at production and do not use a production login token.

### Verification status and limits

This implementation is committed to the PR branch, but it has **not yet been run locally by the repository owner or completed in CI**. The next local validation should run the documented build/test commands and `npm run test:e2e`; the browser suite now requires either a local Caddy binary or Docker. The CI runner can use the pinned Docker fallback if Caddy is not installed.

The local Caddy HTTPS fixture validates Caddy's actual path matcher, reverse proxy behavior, HTTPS request origin, and Secure-cookie handling. It is not a substitute for a publicly trusted certificate and the actual staging Caddy deployment. The opt-in staging smoke test remains unexecuted until a separate staging URL and dedicated token exist.

The staging smoke test verifies normal login/logout, not deterministic server-side session expiry. The deterministic expiry test remains in the isolated local E2E harness, where the test can safely update the disposable auth database. Reproducing expiry against a deployed staging instance would require a separate controlled mechanism to expire that staging session; this test intentionally does not expose a production or staging test-only endpoint for doing so.

### CI failure and correction: Docker Caddy entrypoint

The first Actions run for this Caddy-proxied E2E change reached the browser-test startup but failed before Playwright executed any test. Both Node-version test/build jobs succeeded. The browser job failed while starting the Docker fallback:

```text
docker: Error response from daemon: ... exec: "run": executable file not found in $PATH
```

The pinned Caddy image did not provide the expected executable entrypoint in this invocation. The Docker command passed `run` as the container command, so the runtime attempted to execute a program literally named `run`. The fallback now explicitly invokes `caddy run ...` inside the container. This is a test-harness startup correction; no application or Caddy routing behavior was changed.

The correction is committed separately. A new Actions run is required to establish whether the Caddy listener, internal TLS certificate, and browser assertions all work end-to-end.


### Local Caddy startup failure and correction

The repository owner ran the Caddy-proxied browser suite locally after the previous implementation. The application started and served `GET /web/login`, but the Caddy test process exited before Playwright began:

```text
failed to install root certificate: failed to execute sudo: exit status 1
...
loading initial config: ... listening on :80: bind: permission denied
```

These messages identify two independent setup behaviors:

- The HTTPS site address `https://localhost:3188` activates Caddy automatic HTTPS. Caddy attempts to add an HTTP-to-HTTPS redirect listener on privileged port 80. The local unprivileged test process cannot bind that port, and this is the fatal startup error.
- The `tls internal` issuer attempts to install its generated root CA into host trust stores. That installation is unnecessary for this test because Playwright is explicitly configured with `ignoreHTTPSErrors: true`. The failed `sudo` trust-store operation is noisy and can prompt or fail in non-interactive environments, but it is not the fatal listener error shown here.

The test-only Caddyfile global options are therefore:

```caddyfile
{
    admin off
    auto_https disable_redirects
    skip_install_trust
}
```

`auto_https disable_redirects` retains certificate issuance for the explicit HTTPS site while disabling only the automatic port-80 redirect listener. The separate explicit HTTP readiness site remains available on `127.0.0.1:3189`. `skip_install_trust` keeps Caddy from attempting to modify host trust stores; the test browser continues to accept the isolated local certificate through Playwright's test-only TLS setting.

This change is confined to `e2e/fixtures/Caddyfile`. It does not modify the production Caddy configuration, its route matcher, the Web UI server, or browser navigation behavior.

The repository owner must rerun `npm run test:e2e` locally to verify Caddy startup and all browser scenarios. Until that run completes, this is a configuration-level correction supported by Caddy's documented options, not a claim that the local E2E has passed.


## Verification update: Caddy-proxied local E2E and CI (2026-12-26)

The repository owner has now rerun the complete local validation after the Caddy fixture startup correction. Results:

- `npm run build`: passed.
- `npm test`: passed (46 passed, 0 failed, 0 skipped).
- `npm run test:e2e`: Caddy started successfully and Playwright completed the local suite with 3 passed and 1 skipped.

The three executed Chromium scenarios all passed:

1. E2E-01 unauthenticated root navigation to the login page.
2. E2E-02 successful SPA login through the HTTPS Caddy proxy, including the `/web/_.data` versus `/web.data` routing boundary and Secure session-cookie assertions.
3. E2E-03 deterministic expired-session recovery: the browser retained its HttpOnly cookie, the isolated server-side session row was expired, and submitting the valid token with Enter returned to the authenticated search UI.

The single skipped test is intentional: `e2e/staging-https.spec.ts` is an opt-in deployment smoke test. It is skipped unless both `E2E_STAGING_BASE_URL` and `E2E_STAGING_LOGIN_TOKEN` are supplied. No staging URL or dedicated staging token was supplied for this run. This is not a skipped local regression scenario and does not reduce the three local Caddy/HTTPS browser scenarios that were executed. To run it against a separately deployed staging environment, use `npm run test:e2e:staging` with those two variables; the test refuses the known production hostname and must not be pointed at production.

GitHub Actions for the current PR head commit `67e41e1741221dc3e0ee99db5177695714f6400b` completed successfully: CI run [51918924440](https://github.com/studioddtonline/BOOK-OCR-WEB-UI/actions/runs/51918924440) has conclusion `success`.

### Updated verification boundary

The test-only Caddy fixture has now been exercised locally. The evidence covers the production path matcher, reverse-proxy behavior, local HTTPS origin, Secure-cookie handling, and all three browser scenarios. CI also passes for this PR head.

The optional real-staging smoke test remains unrun because its dedicated staging URL and token are not available. Therefore the suite does not yet verify a publicly trusted certificate or the actual deployed Caddy instance. The original intermittent production symptom is covered by a deterministic browser regression test, but should not be described as conclusively impossible in the deployed environment until a separate staging deployment has passed its smoke test.

No production Caddy configuration, production database, production login token, or public DDNS endpoint was changed or used by this local test run.
