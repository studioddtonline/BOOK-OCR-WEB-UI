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
