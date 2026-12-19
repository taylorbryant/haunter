# Collaboration

Haunter's page editor uses BlockNote, with Yjs and Hocuspocus for collaborative
editing. Canvases use tldraw and its sync protocol. Next.js serves the app and
HTTP API; one persistent Bun worker hosts both WebSocket protocols.

For local setup, follow the [contributor guide](../CONTRIBUTING.md#local-development). Run
`bun run dev` and `bun run dev:collaboration` in separate terminals with the same
environment. Redis is not required for collaborative editing.

## Storage and updates

| Content | Authoritative storage | Readable projection |
| --- | --- | --- |
| Page body | Yjs binary state in `collaborative_documents.state` | `pages.content` for search, sharing, exports, task extraction, backlinks, and history |
| Canvas drawing | Native tldraw room snapshot in `canvas_sync_rooms.snapshot`, including clocks, schema, and tombstones | Document-only `canvases.snapshot` for sharing and exports |
| Titles, hierarchy, membership, and other metadata | SQL rows, updated through the HTTP API | React Query caches on the client |

Page creation seeds the Yjs document and its SQL projection in one transaction.
Editor changes travel as incremental Yjs updates. Each database save stores a
full binary snapshot and updates the SQL projections together. Task actions,
page appends, and history restores also write through the document repository
so the binary state and projections stay consistent.

The canvas SDK handles record synchronization, conflict resolution, presence,
and undo. The worker commits the native room and its readable projection in one
transaction before releasing protocol acknowledgements. Browser commits of one
canvas are spaced at least 100 ms apart (the first change after a quiet period
commits immediately), so a continuous edit stream coalesces into fewer writes and
acknowledgements wait for the next commit rather than for a write per change.
If canvas messages arrive faster than the worker can process them, it pauses
reads from that socket until the pending messages have been processed. Other
clients can keep sending edits, and the worker can still send acknowledgements.
Page save receipts likewise confirm a durable database commit. Seeing a change
in another tab does not by itself prove that it has been saved to the database.

Optional workspace live updates use a separate event stream to refresh lists
and metadata. They do not carry page bodies or canvas edits.

Personal favorite changes use `workspace.favorites.v1` on the same SSE
connection and admission lease. Subscriptions require the authenticated user's
ID, the active workspace, and current membership; authorization is rechecked on
renewal. Hints refresh that user's page or canvas navigation without including
item IDs or content. Polling provides a fallback for missed events. Page-content
hints also refresh open page history, and reconnecting reconciles missed updates.

[Canvas MCP tools](mcp-canvas-editing.md) send authenticated commands to the same
worker. Each batch saves a canvas history snapshot and commits before being
sent to editors. The worker proxy must forward `POST /internal/canvas-command`
alongside the WebSocket routes.

Canvas image previews also use this signed command route. The worker Docker
image includes Chromium; local workers need
`bunx --bun playwright install chromium --only-shell`. Previews render a detached
snapshot outside the room's edit queue, allow one browser at a time, and do not
change canvas history. See [preview inputs and limits](mcp-canvas-editing.md#preview-a-drawing).

### Existing page images

Deploy the collaboration worker with the new image attributes before the web
app so saves retain `imageWidth` and `imageHeight`. New uploads include both
dimensions. To measure older private images, use the app's database and
storage environment and select one workspace. Start with a dry run.

```sh
bun scripts/backfill-image-dimensions.ts --workspace <workspace-id>
bun scripts/backfill-image-dimensions.ts --workspace <workspace-id> --apply
```

Both commands read originals. Only `--apply` saves changes. Each affected
page gets one new revision and an updated timestamp. Block IDs, edit history,
image URLs and chosen display widths stay intact. The script skips unreadable
files, external URLs and trashed pages. Rerun after concurrent edits to pick
up skipped conflicts. Pages with complete dimensions are left alone.

### Notification refresh

The web app subscribes to a private inbox channel on the existing live-update
stream. It covers all workspaces for the signed-in user. Embedded editors
cannot subscribe. Messages carry an empty payload, and the browser fetches
the current inbox through the normal authenticated API.

The badge refreshes on changes and reconnects, with a five-minute backup poll
while the inbox channel is connected. Without that channel it checks every
30 seconds. Opening the panel also refreshes the list. Run the worker and web
app with the same Redis broadcast configuration so assignments made in the
collaborative editor can trigger immediate refreshes.

### Agent presence in page headers

With [workspace live updates](deployment.md#optional-services) enabled
(`REDIS_BROADCAST_URL`, Upstash REST credentials, and
`NEXT_PUBLIC_LIVE_UPDATES=true`), page headers show MCP connections reading,
appending to, updating, archiving, or restoring that page. The agent
indicator identifies its connection name, the member who connected it, and its
current or most recent action. Multiple connections share one participant list.
On smaller screens, the header uses a compact agent icon.

Presence starts only after capability, membership, and page authorization checks.
It describes an executing tool call, not the agent's thinking between calls.
Completed or failed calls remain visible for 15 seconds; a start without a
completion expires after 60 seconds. Disconnecting the live-update stream clears
presence. Events are ephemeral and are not replayed when someone opens the page
or reconnects. Page content, prompts, and error details are not broadcast as
presence. A failed presence publication does not fail the MCP operation.
Each live-update connection supplies a server-time reference. The browser uses
that reference to estimate event age, then expires indicators using elapsed time
instead of its system clock. Reconnecting clears old presence and establishes a
fresh reference. Network latency makes this timing approximate. If a connection
does not supply a valid time reference, presence stays hidden while ordinary
workspace updates continue.
Presence lookups and initial publication share a one-second deadline. If the
lookups exceed it, the MCP action continues without an indicator and still runs
its normal authorization checks. Timed-out lookups cannot publish activity later.

## Worker deployment

The deployment entrypoint is [Dockerfile.collaboration](../Dockerfile.collaboration).
It runs `server/workers/collaboration.ts` with Bun, listens on port 1234, and
checks `/health`. Use a host that supports persistent WebSocket connections,
TLS termination, automatic process restart, and graceful shutdown.

The image installs dependencies with `bun install --frozen-lockfile --omit=dev`.
Keep packages needed to build the canvas bundle or run the worker in
`dependencies`. CI verifies rendering before installing development tools.

Configure these values before starting the worker:

| Setting | Requirement |
| --- | --- |
| `APP_URL` | Same canonical website origin as Next, such as `https://app.example.com` |
| `SQLITE_DB_URL`, `SQLITE_DB_AUTH_TOKEN` | Same persistent database and credentials as Next |
| `BETTER_AUTH_SECRET` | Same signing secret as Next |
| `RESEND_API_KEY`, `RESEND_FROM` | Required by the shared app providers, including when booting the worker |
| `NEXT_PUBLIC_COLLABORATION_URL` | Public worker URL, such as `wss://collab.example.com`; set at worker runtime and before building Next |
| `NEXT_PUBLIC_TLDRAW_LICENSE_KEY` | Pass the web app's tldraw license to the worker for canvas previews when configured |
| `COLLABORATION_HOST`, `COLLABORATION_PORT` | Container defaults are `0.0.0.0` and `1234`; local defaults are `127.0.0.1` and `1234` |

Match the app's optional Blob, Upstash, and Web Push configuration when those
providers are enabled. Supply secrets at runtime, not in the container image.
See [`.env.example`](../.env.example) for the full configuration reference.

### One worker per database

The worker acquires a database lease, renews it every five seconds, and loses
ownership after 30 seconds without renewal. A second worker cannot acquire the
same lease, and expired owners cannot commit writes. This protects persistence;
it does not provide routing across multiple workers.

Keep exactly one worker instance per database. Stop the old instance before
starting its replacement, allow saves to flush, and expect clients to reconnect
during deployment. Do not run a local worker against a database already served
by another worker. Allow at least 30 seconds for graceful shutdown; the checked-in
Fly configuration allows 60 seconds. After a crash, let the lease expire rather
than deleting ownership rows manually.

[fly.collaboration.toml](../fly.collaboration.toml) targets Haunter's production
app, `haunter-collaboration`, in `iad`. It configures one shared CPU, 1 GB RAM,
continuous operation, health checks, and replacement of the existing Machine.
For another environment, use a separate config with its own app name, worker
URL, database, and secrets before deploying.

For the checked-in production configuration:

```sh
fly deploy --config fly.collaboration.toml --ha=false
fly machine list --app haunter-collaboration
fly checks list --app haunter-collaboration
curl --fail https://collab.haunter.app/health
bun --no-env-file scripts/verify-canvas-renderer.ts https://collab.haunter.app
```

Keep `--ha=false` and verify that exactly one Machine exists. Do not add replicas
or switch this configuration to canary or bluegreen deployment. Apply database
schema migrations separately as described in the [deployment guide](deployment.md).

### Canvas rendering on the same worker

Previews and native canvas organization share one admission queue: one active
job and at most two waiting jobs per worker. A preview acquires its slot before
selecting shapes or decoding images. Overflow fails with the existing
`CANVAS_PREVIEW_UNAVAILABLE` or `CANVAS_WORKER_UNAVAILABLE` error. Plain canvas
edits and document collaboration do not enter this queue.

Each job has 20 seconds from admission, including queue wait, image preparation,
browser startup and rendering. Cleanup has up to four additional seconds,
keeping the normal response bound below the command bridge's 30-second timeout.
Browser startup is capped at 12 seconds within the job's remaining budget.
Chromium gets two seconds to close gracefully before its process group is
force-killed. A timed-out job retains its slot until preparation and browser
termination actually finish. If cleanup cannot be confirmed, rendering remains
degraded rather than starting another browser alongside it.

The Docker build creates `.canvas-runtime/preview.js`; production startup never
compiles the tldraw bundle. Local development and tests compile the current
source once per process. To verify the production bundle locally without a
database or credentials:

```sh
bun --no-env-file scripts/build-canvas-browser.ts
NODE_ENV=production bun --no-env-file scripts/verify-canvas-renderer.ts
```

The worker runs a synthetic grouping operation and PNG export at startup.
`/health/renderer` returns 200 only after this verification succeeds and the
renderer is healthy; otherwise it returns 503. It includes readiness, active
and queued work, completed/failed/rejected counts, and the last successful job
time. Runtime errors and timeouts invalidate verification; successful user jobs
do not restore it. Both synthetic checks must finish without an intervening
runtime failure before readiness returns. Invalid user input and queue rejection
do not invalidate verification. Failed verification or a runtime failure triggers
another synthetic probe while idle, at most once per minute. Probes never read
or write user documents.

Keep Fly's routing check on `/health`, which reflects collaboration readiness.
Monitor `/health/renderer` separately and run the verification command after
deployment. A browser failure must not disconnect people editing pages. An
unconfirmed cleanup requires investigating the worker and, if necessary, a
graceful restart.

Each job uses a fresh Chromium process with its OS sandbox explicitly enabled,
a loopback-only Playwright control socket, and a temporary HOME/TMPDIR. Only
PATH, HOME, TMPDIR, LANG and TZ are passed into the process; worker credentials
are not inherited. Browser requests remain restricted to exact in-memory
renderer assets; service workers, WebSockets and downloads are blocked. Run the
container as the provided non-root `bun` user and retain sandbox support when
changing hosts. Ubuntu 24.04 CI additionally installs an executable-specific AppArmor profile
for the downloaded headless shell, following
[Chromium's user-namespace guidance](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md).
This runner configuration is separate from the Fly container.

Structured `canvas.browser.job` logs contain operation kind, outcome, queue,
preparation, launch, render, cleanup and total milliseconds, plus force-kill and
incomplete-cleanup flags. They sample worker RSS and machine free memory while
the job is active. These are process/machine observations, not per-browser RSS
or a hard memory limit. Logs omit drawing contents, document IDs and raw browser
errors. Watch queue rejection, timeout and incomplete-cleanup rates, along with
memory and collaboration latency. One worker shares CPU and RAM across
rendering and collaboration; the queue bounds overlap but does not provide
separate resource isolation.

### Preview origins and authentication

The worker accepts browser connections from `APP_URL`. Add trusted preview
origins to the worker's `COLLABORATION_ALLOWED_ORIGINS` as a comma-separated list
of exact HTTP(S) origins, without paths or wildcards. A stable preview alias
avoids editing the list for each deployment URL.

Each preview must use the same database and auth secret as its worker. Keep
preview databases and workers separate from production. Changing the browser's
`NEXT_PUBLIC_COLLABORATION_URL` requires rebuilding Next; changing the worker's
origin allowlist requires restarting the worker.

Origin checks are separate from authentication. Next issues short-lived tokens
bound to the signed-in session, user, workspace, and resource. The worker also
checks live access and grants viewers read-only sessions. Adding an origin does
not grant access to a workspace. See [authentication origins](deployment.md#authentication-origins)
for the separate settings governing sign-in.

## Offline edits and recovery

| Situation | Page | Canvas |
| --- | --- | --- |
| Connection drops while editing | Yjs updates are retained in IndexedDB and merge after reconnection | The open tab retains edits in tldraw's pending queue and resends them after reconnection |
| Reload before synchronization | Cached body and pending Yjs updates can reload from IndexedDB | The SDK's pending queue does not survive reload; recover the separate local copy into a new canvas or download it |
| Open while the worker is unreachable | Requires a cached body; the app shell and metadata require Next | Initial canvas loading requires a server connection; saved recovery copies remain downloadable |

Keep a disconnected canvas tab open while it reconnects. Canvas recovery copies
are stored separately per account, workspace, canvas, and mounted instance. They
are never automatically loaded over the shared drawing. Use the recovery notice
to create a separate canvas or download a copy.

For pages, save errors offer retry and download actions. **Pages → Recover drafts**
imports downloaded recovery files into new pages. Restoring page history advances
the document generation so old offline edits cannot overwrite the restored body.
The prior local generation stays in **Page history → On this device**, including
any edits that had not reached the server. Copies can be previewed, opened as
new pages, or downloaded; none of these actions changes the restored page.
Whole-page replacements use the same protection.

A normal restore shows a brief confirmation. A compact **Review copy** notice
appears when an archived copy contains edits not confirmed saved, or when an
older copy's sync status is unknown. **Dismiss** hides the notice without deleting
the copy from History. New edits arriving from an older tab can show the notice
again, even within the same generation. Save receipts and archive timestamps are
stored in IndexedDB; older copies without this metadata remain available.
Legacy dismissals without a content fingerprint require review once more;
content-aware dismissal prevents new edits from being hidden by an older dismissal.
Opening a copy uses the existing recovery import endpoint and a stable idempotency
key for retries. A page copy does not include a historical snapshot of its linked
canvases; canvas history is separate.

Browser copies are not account backups. Avoid clearing site data while unsynced
work or recovery copies remain. If browser storage fails, keep the tab open and
download the available copy before navigating away.

## Troubleshooting

- **Worker is unavailable:** Check `/health` and worker logs. A healthy response
  requires an active lease, working lease renewal, and no failed document saves.
  Investigate database connectivity, storage errors, and competing workers before
  restarting repeatedly. A failed save is not acknowledged as durable.
- **Page or canvas reports missing collaborative data:** Confirm that the web app
  and worker use the intended database. Restore missing state from a complete
  database backup using the [restore procedure](#backups-and-database-restore),
  or import an available recovery file as a separate copy.
- **Page or canvas cannot connect:** Check the worker URL embedded in the app
  build, TLS, browser origin allowlist, and matching database/auth secret. Check
  access to the resource and complete the in-app sign-in recovery flow if the
  session expired.
- **Canvas briefly reconnects:** Short-lived token renewal and network changes
  can reconnect the socket. The notice stays hidden for the first five seconds;
  persistent disconnection displays “Reconnecting…”. Save and recovery errors
  appear immediately.
- **Edits sync but cursors are missing:** tldraw hides presence from other tabs
  signed in as the same user. Use two different accounts to test cursors and
  presence. Cursor chat uses `/` on a desktop keyboard.

For page persistence checks, inspect `[data-testid="document-status"]` in the
browser's Elements panel and wait for `data-saved="true"` before reloading.
Routine save messages are intentionally hidden. Canvas undo uses the SDK's
native behavior: undoing a local edit can affect a later remote change to the
same shape, while unrelated remote shapes remain intact.

## Backups and database restore

Back up the full database so binary documents, native canvas rooms, projections,
history, tasks, and accounts stay together. SQL content projections alone do not
preserve collaboration identities or room clocks.

Before restoring a database snapshot, stop all app and worker writers, preserve
the current database, and export work created since the snapshot that must be
kept. Restore with an app revision compatible with that snapshot's schema.

A snapshot restore also needs a new collaboration URL/cache namespace, such as
a new worker hostname configured in both the worker and rebuilt app. Otherwise,
old browser Yjs updates can replay into the restored database. Retain old drafts
for manual recovery. An ordinary worker restart keeps the same URL and namespace.
