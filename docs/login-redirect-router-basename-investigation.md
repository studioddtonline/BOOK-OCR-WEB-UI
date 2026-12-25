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
