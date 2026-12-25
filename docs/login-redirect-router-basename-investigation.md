# Login redirect and router basename investigation

## Status and scope

This document records the investigation that led to replacing PR #14 with this PR. It distinguishes the /web.data regression observed while testing PR #14 from the original blank-screen symptom after a long-idle session expired.

The current evidence explains the URL regression caused by changing the router basename to /web. It does not establish that this was the cause of the original blank screen on the unmodified application. That session-expiry scenario still requires a controlled end-to-end browser reproduction.

## Deployment contract

The application is published at https://ddns.s13e.net/web/.

Caddy routes /web and /web/* to the Web UI process. Consequently, /web/_.data is routed to the Web UI, while /web.data does not match either path and falls through to the other handler. The routing configuration is intentional; it should not be broadened to accommodate an incorrectly generated URL.

The canonical public base and React Router basename are both /web/. The trailing slash is significant to URL generation for the application root and its Single Fetch requests.

## Observations from the PR #14 browser test

The browser test on PR #14 showed this sequence:

1. POST /web/login.data returned HTTP 202.
2. The response body was a React Router Single Fetch redirect payload containing redirect: "/" and status: 302.
3. The response did not contain an HTTP Location header. That is expected for this Single Fetch response format; it is not evidence that the redirect was omitted.
4. The client then requested GET /web.data, which returned 404 from the Caddy fallback. The Web UI Node process did not log this request.

This is consistent with the basename change made by PR #14:

- With basename /web, resolving the application root / produces /web.
- React Router Single Fetch appends .data when the target pathname does not end in a slash, producing /web.data.
- That path is outside the Caddy /web and /web/* matcher.

With the canonical basename /web/:

- Resolving / produces /web/.
- Single Fetch uses the /_.data suffix for a pathname ending in a slash, producing /web/_.data.
- That request remains under /web/* and is routed to the Web UI.

Relevant React Router 8.5.3 implementation (the version pinned by the PR #14 lockfile): [prependBasename and stripBasename](https://github.com/remix-run/react-router/blob/react-router%408.5.3/packages/react-router/lib/router/utils.ts), [Single Fetch URL construction](https://github.com/remix-run/react-router/blob/react-router%408.5.3/packages/react-router/lib/dom/ssr/single-fetch.tsx), and [server-side Single Fetch URL normalization](https://github.com/remix-run/react-router/blob/react-router%408.5.3/packages/react-router/lib/server-runtime/urls.ts).

## Lazy Route Discovery: actual matching behavior

The earlier investigation document incorrectly stated that stripBasename() accepts pathname /web with basename /web/. The React Router source shows the opposite.

In stripBasename(), the prefix check runs before the trailing-slash adjustment:

```ts
if (!pathname.toLowerCase().startsWith(basename.toLowerCase())) {
  return null;
}
```

Therefore /web does not match basename /web/. The later startIndex adjustment cannot change that result. The PR #15 test that expected matchRoutes(routes, "/web", "/web/") to match was wrong and has been removed.

The server-side manifest path has the same relevant behavior in React Router 8.5.3 and 8.5.5:

1. getPathsWithAncestors() turns a link such as /web/login into the paths /web and /web/login.
2. handleManifestRequest() passes each path to matchServerRoutes().
3. matchServerRoutes() delegates to the server staticHandler.match(), which is configured with the build basename /web/.
4. The /web ancestor does not match that basename, while /web/login does.

This does not, by itself, show that the index route is omitted. The initial document's partial manifest is built from the router's already basename-stripped location and its parent paths. For a document loaded at the app root or at a nested route, that initial manifest includes the root/index match as appropriate. The extra /web ancestor patch is therefore not the mechanism that supplies the root index route. The previous test incorrectly used a standalone matchRoutes() call as proof of server manifest behavior and asserted a result the library does not produce.

## React Router 8.5.5 assessment

React Router 8.5.5 was released on 2026-12-16. It is worth evaluating as a routine patch update, but its release changes do not fix the specific /web versus /web/ matching behavior described above.

The relevant 8.5.5 change, PR [#15937](https://github.com/remix-run/react-router/pull/15937), adds a matching-cost and batch-size threshold to manifest handling. When a sufficiently large batch exceeds the route-matching budget, the server sends the full route manifest and the client switches to initial discovery. For ordinary-sized batches, the server continues to match the requested paths individually. This application has a small route tree, so that fallback is not expected to apply to its normal discovery requests.

The 8.5.5 change concerning invalid sessions applies to React Router's in-memory session storage. This application does not use that storage: its authentication sessions are managed by the application's own SQLite-backed SessionStore in src/auth/session-store.ts. That release note is therefore not evidence that upgrading will fix this application's expired-session flow.

The dependency lockfile currently pins the React Router packages to 8.5.3. A coordinated update of react-router, @react-router/dev, @react-router/node, @react-router/express, and @react-router/serve to 8.5.5 can be evaluated separately, with the lockfile regenerated by the project's normal npm workflow. It should be treated as a framework maintenance update, not as the root-cause fix for the observed URL behavior.

## Decision

- Keep APP_BASE_PATH = "/web/" as the single canonical basename used by React Router.
- Do not introduce a second basename with the trailing slash removed.
- Do not disable Lazy Route Discovery to hide the issue.
- Do not change Caddy routing to proxy /web.data.
- Do not replace React Router SPA navigation with ordinary HTML form submission.
- Treat the /web.data request as a regression introduced by PR #14's basename change, not as proof that the original session-expiry issue has been solved.
- Do not claim that React Router 8.5.5 fixes the /web ancestor matching behavior or the application's SQLite session lifecycle.

## Browser verification required

After the canonical basename is retained, verify the login redirect in the browser Network panel:

1. The manifest request for the login route may include the ancestor path /web. That ancestor does not match the /web/ basename; its presence is not evidence that the root index route was omitted from the initial document manifest.
2. The login action may POST to /web/login.data and return the 202 Single Fetch redirect payload.
3. The follow-up root data request must be /web/_.data, not /web.data.
4. The follow-up request must reach the Web UI process and the application root must render.

Separately reproduce the original expired-session scenario with a controlled short TTL. Confirm the complete sequence from an authenticated page, through the expired-session redirect, login submission, redirect response, follow-up data request, and final rendered page. The basename tests in this PR do not substitute for that end-to-end session lifecycle test.

## Supersedes PR #14

This PR is a clean replacement for [PR #14](https://github.com/studioddtonline/BOOK-OCR-WEB-UI/pull/14). PR #14 changed the router basename and caused the observed /web.data routing regression. This replacement retains the canonical /web/ basename and records the verified behavior and remaining session-expiry investigation.