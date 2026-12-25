# Login redirect and router basename investigation

## Status and scope

This document records the investigation that led to replacing PR #14 with this PR, and the subsequent Lazy Route Discovery analysis.

The evidence now points to a distinction that the earlier version of this document missed: preserving the canonical `/web/` basename avoids the `/web.data` URL regression, but it does not by itself guarantee that a route absent from the initial lazy manifest can be discovered during a redirect. The original blank-screen symptom and the `/web.data` regression are separate failure modes.

The current working hypothesis is that the index route is absent from the initial manifest when the browser first renders `/web/login`, and the lazy discovery path needed to add it is affected by the `/web` ancestor/basename mismatch. The user's browser test that `routeDiscovery: { mode: "initial" }` makes the login flow work is important experimental evidence for this hypothesis. The exact lazy-manifest request/response sequence still needs to be captured to establish every internal step.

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

Relevant React Router 8.5.3 implementation (the version pinned by the lockfile): [prependBasename and stripBasename](https://github.com/remix-run/react-router/blob/react-router%408.5.3/packages/react-router/lib/router/utils.ts), [Single Fetch URL construction](https://github.com/remix-run/react-router/blob/react-router%408.5.3/packages/react-router/lib/dom/ssr/single-fetch.tsx), and [server-side Single Fetch URL normalization](https://github.com/remix-run/react-router/blob/react-router%408.5.3/packages/react-router/lib/server-runtime/urls.ts).

## Lazy Route Discovery: corrected analysis

The earlier investigation document made two mistakes:

- It incorrectly stated that `stripBasename()` accepts pathname `/web` with basename `/web/`. The React Router source shows the opposite.
- It then inferred too much from that matching result, concluding that the unmatched `/web` ancestor could not explain an index route missing after login. That conclusion was not justified.

In React Router 8.5.3, `stripBasename()` checks the basename prefix before adjusting the trailing slash:

```ts
if (!pathname.toLowerCase().startsWith(basename.toLowerCase())) {
  return null;
}
```

Therefore `/web` does not match basename `/web/`. The later `startIndex` adjustment cannot change that result. The PR #15 test that expected `matchRoutes(routes, "/web", "/web/")` to match was wrong and has been removed.

The server-side manifest path also generates ancestor paths. For a link such as `/web/login`, `getPathsWithAncestors()` includes `/web` and `/web/login`. The `/web` ancestor does not match basename `/web/`, while `/web/login` does. This proves the mismatch exists in the discovery path; it does not alone prove the complete client-side failure sequence.

The earlier statement that the initial partial manifest includes the index route "as appropriate" was too broad and is withdrawn. The initial document at `/web/login` is rendered for the root/login branch. The index route is a different branch and is not necessarily part of that initial route set. Lazy Route Discovery is specifically designed to add route metadata later as the user navigates. If the post-login transition needs the index route, the discovery step that should supply it is therefore material to this bug.

## Why `routeDiscovery: { mode: "initial" }` is a proper solution candidate

React Router's documented configuration supports two modes:

- `mode: "lazy"` (the default): route metadata is discovered progressively as users navigate.
- `mode: "initial"`: all routes are included in the initial manifest.

This option has been available since React Router 7.6.0. It is a supported framework configuration, not an undocumented workaround or a custom patch. The official documentation explicitly describes `mode: "initial"` as the choice to include all routes in the initial manifest. See [React Router Lazy Route Discovery](https://reactrouter.com/explanation/lazy-route-discovery) and [the react-router.config.ts routeDiscovery option](https://reactrouter.com/api/framework-conventions/react-router.config.ts).

The distinction between route metadata and route implementation code matters for the cost assessment. The manifest contains metadata such as route IDs, JavaScript/CSS import references, and whether routes have loaders/actions; it does not contain the route module implementations themselves. Thus, `mode: "initial"` does not mean eagerly downloading and executing every route's component code. It moves the small route-description metadata for all routes into the initial manifest and avoids depending on later discovery requests.

This application currently declares seven routes in `app/routes.ts`: login, logout, search API, search-status API, the index route, record detail, and book detail. This is a small route tree, not an application with hundreds of routes where progressive manifest discovery would have material scaling value. The expected cost is therefore a modest increase in initial manifest metadata, while the benefit is eliminating a separate discovery step for routes in this small application. The exact byte increase has not been measured and should not be invented; it can be checked from the production build if needed.

The user's observed test that setting `routeDiscovery: { mode: "initial" }` resolves the blank-screen transition is direct application-specific evidence in favor of this configuration. Combined with the small route count and React Router's documented intended use of this option for applications that do not need lazy discovery, the cost/benefit balance favors using `mode: "initial"` rather than changing the canonical basename or building custom discovery behavior.

This is not "hiding" a bug by changing navigation semantics. It selects the framework's supported manifest-delivery strategy that fits this application's size and removes the failing lazy-discovery dependency from the login-to-index transition.

## React Router 8.5.5 assessment

React Router 8.5.5 was released on 2026-12-16. It is worth evaluating as a routine patch update, but its release changes do not fix the specific `/web` versus `/web/` matching behavior described above.

The relevant 8.5.5 change, PR [#15937](https://github.com/remix-run/react-router/pull/15937), adds a matching-cost and batch-size threshold to manifest handling. When a sufficiently large batch exceeds the route-matching budget, the server sends the full route manifest and the client switches to initial discovery. For ordinary-sized batches, the server continues to match the requested paths individually. This application has a small route tree, so that fallback is not expected to apply to its normal discovery requests.

The 8.5.5 change concerning invalid sessions applies to React Router's in-memory session storage. This application does not use that storage: its authentication sessions are managed by the application's own SQLite-backed SessionStore in `src/auth/session-store.ts`. That release note is therefore not evidence that upgrading will fix this application's expired-session flow.

The dependency lockfile currently pins the React Router packages to 8.5.3. A coordinated update of `react-router`, `@react-router/dev`, `@react-router/node`, `@react-router/express`, and `@react-router/serve` to 8.5.5 can be evaluated separately, with the lockfile regenerated by the project's normal npm workflow. It should be treated as a framework maintenance update, not as the root-cause fix for the observed URL behavior.

## Recommended direction

- Keep `APP_BASE_PATH = "/web/"` as the single canonical public base and React Router basename.
- Configure `routeDiscovery: { mode: "initial" }` in `react-router.config.ts`.
- Do not introduce a second basename with the trailing slash removed.
- Do not change Caddy routing to proxy `/web.data`.
- Do not replace React Router SPA navigation with ordinary HTML form submission.
- Do not add custom route-discovery logic unless a future increase in route count makes lazy discovery materially valuable.
- Treat the `/web.data` request as a separate regression introduced by PR #14's basename change, not as the original blank-screen cause.
- Treat the `mode: "initial"` configuration as the leading fix candidate for the blank-screen transition, subject to the browser verification below.

## Browser verification required

After setting `routeDiscovery: { mode: "initial" }` while retaining basename `/web/`, verify in a production build and browser:

1. The initial manifest contains metadata for all seven route IDs, including the index route.
2. Login submission still POSTs to `/web/login.data` and returns the expected 202 Single Fetch redirect payload.
3. The redirect to the application root completes and the index route renders without a blank screen.
4. No `/web.data` request occurs. The canonical basename should continue to generate `/web/_.data` where a root Single Fetch request is needed.
5. Confirm that route module JavaScript for record/book pages is still loaded on demand rather than all being fetched at initial load.

Separately reproduce the original expired-session scenario with a controlled short TTL. Confirm the complete sequence from an authenticated page, through the expired-session redirect, login submission, redirect response, and final rendered page.

## Supersedes PR #14

This PR is a clean replacement for [PR #14](https://github.com/studioddtonline/BOOK-OCR-WEB-UI/pull/14). PR #14 changed the router basename to make the `/web` discovery ancestor match, but that also changed root URL generation and caused the observed `/web.data` routing regression. The better-supported direction is to retain the canonical `/web/` basename and use React Router's documented `routeDiscovery: { mode: "initial" }` option for this small route tree.
