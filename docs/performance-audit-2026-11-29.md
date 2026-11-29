# Haunter performance audit, November 29, 2026

Revision `88fef48` (main after PR #200). This pass reviews the whole codebase
rather than one route: the request path on Vercel, the collaboration worker on
Fly, the Turso round trips behind both, the client's steady-state traffic, and
the production bundle. It builds on the three earlier audits, which already fixed
the largest cold-load costs ([audit](performance-audit.md),
[scale](performance-at-scale.md), [shell startup](shell-startup-performance.md)).

## Method and limits

- Static review of every route, layout, use case, repository, worker hook and
  client query option, with the relevant runtime code in `node_modules` read to
  confirm behaviour (Beignet memo scope, libsql transport selection, Hocuspocus
  message hooks, Upstash rate limiter).
- A production `next build` of this revision for the chunk inventory. Sizes are
  gzip of the emitted files.
- No new browser timings. Where a figure comes from an earlier audit it is cited
  as such. Request and query counts below are derived from the code paths and
  should be confirmed with the counters described in [Verification](#verification).

Production topology assumed from the configuration: Next.js on Vercel Node
functions, Turso over HTTPS (the Node libsql client maps `libsql://` to `https`,
so every statement is one request and an interactive transaction is one request
per statement), one Fly machine in `iad` with a shared vCPU and 1 GB running
Hocuspocus, tldraw sync and a headless Chromium renderer, Upstash Redis for rate
limits, stream leases and live context.

## Summary

The cold path is in good shape after the previous passes. The remaining cost is
steady-state traffic: an open tab, an open document and an active drawing each
generate a constant stream of function invocations and Turso statements that
grows linearly with users, independent of whether anything changed. Those are
the items ranked highest below. The second group is write amplification on
saves. The third is a handful of per-request round trips that can be removed
cheaply.

| # | Finding | Effort | Expected effect |
| ---: | --- | --- | --- |
| 1 | 30 s polling on every list query, even with live updates connected | S | Largest cut in idle invocations and Turso reads |
| 2 | Three auth round trips per load and per minute to re-verify the session | S | ~3 invocations and 3–4 DB reads per minute per tab removed |
| 3 | Attachments served `no-store` through a function, with a rate-limit and DB check per image | S | Image loads become browser-cached; one invocation per image per hour instead of per view |
| 4 | Worker re-authorises each connection every 5 s while messages flow (cursor moves count) | S–M | Hundreds of Turso reads per minute removed at modest concurrency |
| 5 | Worker polls committed changes once per second per workspace | S | 60 reads per minute per active workspace removed |
| 6 | Full page state and full `pages.content` written every ≤ 2 s; full canvas room written every 100 ms | M | Multi-MB write amplification on large documents and drawings |
| 7 | Page save runs 12+ sequential statements in one interactive transaction | M | Save latency scales with Fly→Turso RTT; one batched pre-read removes half |
| 8 | No client router cache (`staleTimes`), so every client navigation refetches the segment | S | Back/forward and Home↔Tasks↔Page become instant |
| 9 | Duplicate notification badge query and other foldable per-load requests | S | 2–4 fewer requests per cold load |
| 10 | Emoji picker bundled into the editor chunk | S | ~10–15 kB gz off the page route |
| 11 | Search is `LIKE` over text columns plus per-canvas JSON scans | M | Only matters past several thousand pages; plan FTS5 |

Effort: S under a day, M a few days with verification.

## 1. Steady-state client traffic

### 1.1 Every list query polls every 30 seconds

`protectedRefetchInterval` returns a flat 30,000 ms whenever the session is not
blocked ([client/session-recovery.ts](../client/session-recovery.ts)). It is
attached to `listPages`, `getPageNavigation`, `getCanvasNavigation`,
`listTasks`, `getPageMetadata`, `getPage`, `listCanvases`, `getCanvasMetadata`,
`listNotifications` and the search query. The interval does not change when
`NEXT_PUBLIC_LIVE_UPDATES` is on and the SSE stream is connected, even though
the stream already invalidates these queries on change and reconciles them on
reconnect ([features/collab/client/broadcasts.ts](../features/collab/client/broadcasts.ts)).

Code-derived estimate for one visible Home tab: six polled queries per 30 s
(pages, page navigation, canvas navigation, two task lists, notification badge).
Each API request costs a function invocation, one `member` read for the role,
and one or two use-case reads (the navigation use cases issue two in parallel).
That is about 12 invocations and 28 Turso statements per minute, before the
session checks in 1.2. React Query pauses intervals in hidden tabs, so this is
per visible tab. A 1,000-page workspace re-downloads about 29 kB of compressed
page metadata every 30 s ([shell startup](shell-startup-performance.md)).

Recommendation:

- Make the interval depend on live-update state: 30 s only when live updates
  are disabled or the stream is disconnected; several minutes when connected.
  The broadcast subscription already requests a reconciliation fetch after
  every reconnect, so correctness does not depend on the short interval.
- Add weak ETags to list endpoints (hash of the serialized body, or
  `max(updated_at)` plus row count for `listPages`) and send `If-None-Match`
  from the client, so unchanged polls return 304 with no body. This also helps
  the polling-only deployment mode.
- Fold `getPageNavigation` and `getCanvasNavigation` into one request; they are
  always fetched together by the sidebar and Home.

Verify: count `/api/` requests and Turso statements over five idle minutes on
Home and on a page, with live updates on and off.

### 1.2 Session verification costs three requests per load and per minute

`verifyBrowserSession` performs `GET /api/auth/get-session?disableCookieCache=true`
(a database session and user read, bypassing the cookie cache that the server
relies on), sometimes a second POST to the same path, then
`GET /api/auth/organization/get-active-member` (another read)
([client/session-verification.ts](../client/session-verification.ts)). The
provider runs it on mount, on every visibility change, and every 60 s while the
user has interacted in the last five minutes
([components/session-recovery-provider.tsx](../components/session-recovery-provider.tsx)).
The shell-startup follow-up listed this as a remaining cost; this audit confirms
it is also a steady-state one: about three invocations and three to four Turso
reads per active minute per tab, each a separate function.

Recommendation:

- Add one app endpoint that returns `{ userId, activeOrganizationId, role }`
  from a single joined query (`session` → `member`), and call it instead of the
  three Better Auth routes. The worker already has this exact join in
  `checkDocumentAccess`.
- Skip the mount-time check when the HTML was server-rendered moments ago; the
  layout already validated the session and resolved the role for that render.
  Keep the check on visibility regain, on `storage`/`online` events, and when a
  request returns 401/403.
- Lengthen the idle interval (for example 5 minutes) unless the draft registry
  holds unsaved edits; the registry already knows.

### 1.3 Attachments are never cached and are proxied through a function

Attachment keys embed a fresh `uploadId`, and the upload definition stores the
blob with `private, max-age=31536000, immutable`
([features/pages/uploads/attachment.ts](../features/pages/uploads/attachment.ts)).
The read route then serves them with `cache-control: private, no-store`
([app/api/files/[...key]/route.ts](../app/api/files/[...key]/route.ts)), so every
render of an image block costs a function invocation, an Upstash rate-limit
round trip (`files:${userId}`), a `pages` read plus gate check, and the full
object body streamed from Vercel Blob through the function. A page with ten
images pays this ten times per visit, and again on every revisit.

Recommendation: respond with `Cache-Control: private, max-age=3600` (or longer)
and an `ETag` derived from the key; return 304 on `If-None-Match`. The
authorization trade-off is that a member who loses access can still see a
cached image until the TTL expires, which is bounded. For large files, consider
a 302 to a short-lived signed Blob URL so bytes do not transit the function.

### 1.4 Foldable per-load requests

- The notification centre runs two queries for the same data: a badge query
  with `limit: 1` and the list with `limit: 30`; both return `unreadCount`
  ([features/notifications/components/notification-center.tsx](../features/notifications/components/notification-center.tsx)).
  Read `unreadCount` from whichever is loaded and drop the other.
- `recordPageView` fires on every page open and costs an Upstash rate-limit
  hit plus three statements (`findMetaById`, `assertPageInScope`, upsert). The
  `openDocumentSession` command runs on the same open and already reads the
  page and authorizes it; recording the view there saves a request and two
  statements.
- `getChangelogStatus`, `getNotificationSettings` and the client-side
  `listOrganizations` refetch each cost an invocation on every cold load. The
  layout already loads releases and the workspace list; the changelog status
  and settings could be dehydrated with the shell data.
- The serialized changelog passed to the footer is 11.7 kB (4.1 kB gzip) in
  every authenticated RSC payload; it is only needed when the dialog opens.
  Low priority.

## 2. Collaboration worker and Turso

### 2.1 Re-authorization every 5 seconds per connection

`beforeHandleMessage` re-runs `authorize` whenever 5 s have passed since the last
check ([infra/documents/hocuspocus.ts](../infra/documents/hocuspocus.ts)). Hocuspocus
calls this hook for every incoming message, including awareness updates, so a
user moving a cursor re-authorizes every 5 s for as long as they are active.
`checkDocumentAccess` is two statements (a four-table join and a separate
generation read) ([infra/documents/access.ts](../infra/documents/access.ts)). A
30 s per-connection timer repeats the same check while idle, and the token
refresh every 120 s repeats it again. The canvas sync server mirrors the 5 s /
30 s pattern ([infra/canvases/sync-server.ts](../infra/canvases/sync-server.ts)).

Ten people editing one page with cursors moving: roughly 240 Turso statements
per minute for authorization alone, from one shared vCPU.

Recommendation:

- Fold the generation check into the main join (one statement).
- Cache the result per `(sessionId, pageId)` across connections for the 5 s
  window, so awareness storms from one user cost at most one read per window.
- Consider raising the message-path interval to 15–30 s. Revocation latency is
  the trade-off; the committed-change poll in 2.2 already detects page deletion
  and generation changes, so the message-path check mainly covers membership
  changes.

### 2.2 Committed-change poll every second

`refreshCommittedChanges` runs on a 1 s timer and issues `findChanged` for every
workspace with an open document ([infra/documents/hocuspocus.ts](../infra/documents/hocuspocus.ts)).
That is 60 statements per minute per active workspace regardless of activity,
and `findChanged` selects every column including the state blob when a change
exists.

Recommendation: 3–5 s is enough for HTTP-originated edits to appear, or publish
a "document committed" event from the Next app over the Redis broadcast that
already exists and poll only as a fallback. Select only `page_id, revision,
generation` first and fetch the state for changed rows.

### 2.3 Save transaction depth

`persistPageBody` runs one interactive transaction with these sequential
statements: worker lease, generation, `findChanged`, `findMetaById`, latest
version timestamp, then (every 10 minutes) checkpoint read, page-in-scope check,
version insert, version list, version prune; then commit (page read, document
update, page update); then task reconciliation (`listByPage`, one `findRole` per
distinct assignee, one write per changed task block, notification writes); then
link reconciliation (source read, target read, current links read, delete and
insert) ([infra/documents/persistence.ts](../infra/documents/persistence.ts),
[features/tasks/lib/reconcile-page-tasks.ts](../features/tasks/lib/reconcile-page-tasks.ts),
[infra/pages/drizzle-page-link-repository.ts](../infra/pages/drizzle-page-link-repository.ts)).
Over HTTPS each is a round trip, so a routine save is at least 12 × RTT from
Fly to Turso before any CPU work. The 44 ms measured earlier was against a local
SQLite file and excludes this.

Recommendation:

- Merge the pre-reads into one statement: document revision and generation,
  page metadata and the latest version timestamp can come from a single
  `SELECT` with joins or scalar subqueries.
- Use the libsql batch API for independent writes (document update and page
  update; link delete and insert).
- Drop `assertPageInScope` inside `pageVersions.create` when the caller has
  already verified the page in the same transaction.
- For the worker specifically, evaluate a Turso embedded replica (`syncUrl`):
  reads become local file reads and only writes cross the network. The worker
  is a single long-lived process, which is the case embedded replicas are for.

### 2.4 Write amplification

Pages: every store writes the full Yjs state blob and the full `pages.content`
projection plus `search_text`, at most every 2 s while typing
(`debounce: 300, maxDebounce: 2000`). At 3,000 blocks the earlier audit measured
a 1.93 MB state and a 1.92 MB projection, so sustained typing in a large page
uploads about 4 MB every 2 s from Fly to Turso and rewrites both rows each time.

Canvases: `CANVAS_PERSIST_INTERVAL_MS = 100` spaces commits 100 ms apart, and
each commit writes the full room JSON and the full projected snapshot plus a
recomputed search projection ([infra/canvases/sync-server.ts](../infra/canvases/sync-server.ts),
[infra/canvases/drizzle-canvas-repository.ts](../infra/canvases/drizzle-canvas-repository.ts)).
A 3,000-rectangle drawing is about 1.6 MB per copy. Active drawing can therefore
write several MB per second.

Recommendation:

- Scale the page debounce with state size: keep 2 s for small documents, allow
  5–10 s above a few hundred kB. Clients already hold unsaved updates in
  IndexedDB and receive explicit persistence receipts, so a longer interval
  does not lose work.
- Raise the canvas interval to 1–2 s; `immediate` flushes on disconnect and
  explicit commands already exist.
- Consider writing `pages.content` only at checkpoint time or when the document
  goes idle, and projecting on demand for the few readers that need JSON
  (shares, exports, HTTP reads).

### 2.5 Worker sizing

One shared vCPU and 1 GB host Hocuspocus, tldraw sync and a warm headless
Chromium for canvas rendering ([fly.collaboration.toml](../fly.collaboration.toml),
[server/workers/collaboration.ts](../server/workers/collaboration.ts)). Document
validation at 3,000 blocks is tens of milliseconds of CPU per save; rendering
jobs and Chromium's own memory compete with it. Move rendering to its own
machine, or at least a performance CPU with memory alerts, before concurrency
grows.

## 3. Per-request work on Vercel

### 3.1 Authenticated layout render

Each authenticated HTML render runs: session from the cookie cache (no
statement), `member.findRole` (one), then in parallel `listOrganizations` (one,
through Better Auth), two page-navigation reads, two canvas-navigation reads and
`listPages` (one). About seven statements in two serial hops
([app/(app)/layout.tsx](../app/(app)/layout.tsx), [app/(app)/_shell-data.ts](../app/(app)/_shell-data.ts)).
The favorites and recents pairs can each be one statement (select both
timestamps, filter `favorited_at IS NOT NULL OR last_viewed_at IS NOT NULL`,
split in code). Low priority; the structure is sound.

### 3.2 Client router cache is disabled by default

`next.config.js` sets no `experimental.staleTimes`, so the App Router treats
dynamic segments as stale immediately and refetches the RSC payload on every
client navigation, including back/forward between Home, Tasks and a page just
visited. Each refetch is a function invocation plus the segment's reads. Setting
`staleTimes: { dynamic: 30 }` (or higher) makes those navigations instant; React
Query already owns data freshness for every list on those screens.

### 3.3 Upstash on the request path

Rate-limited contracts (`setPageFavorite`, `recordPageView`, `createPage`,
`savePageContent`, search, live-context reports, shares) add one Upstash REST
round trip each. Live-context reports then cost two Upstash calls (limiter plus
the `EVAL` that stores the report) per POST, up to 240 per minute per user. The
rate limits on `recordPageView` and live context mostly protect against
runaway clients; an in-process limiter would suffice there, or the two Redis
operations could share one script.

### 3.4 Search

Workspace search is `LIKE '%needle%'` over `title` and `search_text` for every
page, plus, for canvases, a `json_each` over `search_content` per canvas and a
`json_tree` scan of the parent page's JSON per inline canvas
([infra/search/workspace-search-repository.ts](../infra/search/workspace-search-repository.ts)).
The earlier audit measured 8.7 ms at 1,000 pages locally; the cost is linear in
total text and in canvas count. Plan an FTS5 table maintained from
`search_text` when workspaces approach several thousand pages, and store the
inline-canvas membership (`page_id` already exists on `canvases`) so the
`json_tree` existence check can be dropped.

## 4. Client bundle and rendering

Chunk inventory from this revision's production build (gzip):

| Chunk | Size | Contents | Loaded by |
| --- | ---: | --- | --- |
| tldraw | 424 kB | tldraw editor, store, Base UI | Canvas routes and canvas blocks only (dynamic) |
| editor | 144 kB | BlockNote, ProseMirror, frimousse emoji picker | Page routes (dynamic, warmed on intent) |
| markdown | 96 kB | ProseMirror, remark/micromark pipeline bundled by BlockNote | Page routes |
| chrono | 47 kB | chrono-node | On focus of a task composer (dynamic) |
| schemas | 31 kB | zod and app contracts | All routes |
| stylesheet | 31 kB | Tailwind plus BlockNote overrides | All app routes |

Findings:

- The emoji picker (`frimousse`) is in the editor chunk because
  `callout-block.tsx` imports `components/ui/emoji-picker` statically. The page
  icon panel already loads the same component on demand; the callout can do the
  same. The picker also fetches emoji data from jsDelivr on first open, which is
  acceptable for an on-demand surface but is worth self-hosting if it is ever
  opened automatically.
- BlockNote's markdown import/export pipeline rides along with the editor and
  cannot be tree-shaken from the app; it is a known upstream cost.
- zod is present once (31 kB chunk), not duplicated across chunks.
- No image optimisation is involved; attachments render through `<img>` with
  the route in 1.3, and all generated icons are static.

Rendering:

- `DeviceTimeProvider` changes its context value every minute, re-rendering
  `HomeView`, `TaskList`, `NotificationCenter` and `DueDatePicker`. `TaskRow` is
  memoised so the per-minute cost is small; `PageTreeRow` is not memoised but
  only re-renders when the tree data object changes, which React Query's
  structural sharing prevents on unchanged polls.
- The editor's `useEffect` set is lean; no handler projects the full document
  on each keystroke. Live-context reports are coalesced (300 ms / 1 s).
- Next 16 supports `reactCompiler: true`. The large client components
  (`task-list.tsx`, `page-tree.tsx`, `haunter-editor.tsx`) are candidates, but
  the benefit should be measured against the interaction benchmark before
  adopting it.

## 5. Already in good shape

Noted so the next pass does not re-audit them: signed cookie session cache;
request-scoped memo on `findRole` (confirmed per-request in `@beignet/core/memo`,
not process-wide); server-rendered sidebar with streamed hydration; lazy
editor, calendar, parser, highlighter and dialogs; intent-based prefetch;
WebSocket compression for large sync messages; WAL and `synchronous=NORMAL`
locally; immutable cache headers on uploaded blobs; IndexedDB update
compaction every 128 writes; static guides and changelog; metadata-only canvas
hydration and grants; worker fencing through the database lease.

## Verification

- Wrap `databaseClient.execute` in a diagnostic build to count statements per
  request and per worker hook, keyed by route and hook name. Record a cold load
  plus five idle minutes on Home and on a page, with live updates on and off,
  and compare against the estimates in 1.1 and 1.2.
- Count Vercel function invocations per user-hour from the deployment logs
  before and after items 1–3 and 8.
- Log `checkDocumentAccess` and `findChanged` call rates on the worker during a
  two-editor session with continuous cursor movement.
- For 2.4, log bytes written per save and saves per minute on the 1,000-block
  and 3,000-rectangle fixtures from [performance at scale](performance-at-scale.md).
- Re-run `bun run benchmark:documents --sync` after any change to the save
  transaction, and the [interaction benchmark](editor-benchmarks.md) after any
  change to polling or rendering.
