# Collaboration

Run **one persistent worker per database**.
[Local setup](../CONTRIBUTING.md#local-development) starts Next and the worker
separately. Both use the same database and signing secret. Redis is optional for
editing.

## Storage and saves

| Content | Authoritative state | Readable projection |
| --- | --- | --- |
| BlockNote page | Yjs binary in `collaborative_documents.state` | `pages.content` |
| tldraw canvas | Native room in `canvas_sync_rooms.snapshot`, including clocks and tombstones | `canvases.snapshot` |

Hocuspocus exchanges incremental Yjs updates. Each save persists the full binary
document with its projections, including tasks, links, and search text. Route task
edits, appends, and restores through the document repository to keep them consistent.

The worker commits canvas rooms and readable snapshots together before acknowledging
changes. A peer seeing an edit can precede the durable save. Wait for a save receipt
before reloading. Titles, hierarchy, and membership use the HTTP API.

## Worker deployment

Use [Dockerfile.collaboration](../Dockerfile.collaboration) and the
[shared settings](deployment.md#configure-the-app-and-worker), including Resend
credentials. Match optional Blob, Redis, and push settings. The container listens on
`0.0.0.0:1234`. Local workers default to loopback. Configure `COLLABORATION_HOST` and
`COLLABORATION_PORT` as needed.

Terminate TLS at a proxy that forwards WebSocket upgrades and signed
`POST /internal/canvas-command` requests. Next issues short-lived, resource-bound
tokens. The worker checks live access and grants viewers read-only sessions.

**Stop the old instance before starting its replacement.** Allow at least 30 seconds for
pending saves to flush. The worker renews a database lease every five seconds. After a
crash, let the lease expire after 30 seconds. Never clear ownership rows manually or
attach a second local worker to the same database.

[The Fly configuration](../fly.collaboration.toml) targets
**haunter-collaboration in production**. Use another config for previews. Keep
`--ha=false`, avoid overlapping deployments, and verify exactly one Machine is running.

```sh
fly deploy --config fly.collaboration.toml --ha=false
fly machine list --app haunter-collaboration
fly checks list --app haunter-collaboration
curl --fail https://collab.haunter.app/health
bun --no-env-file scripts/verify-canvas-renderer.ts https://collab.haunter.app
```

### Canvas rendering on the same worker

Canvas previews and native grouping use sandboxed Chromium. Keep the non-root container
user, OS sandbox, and production dependencies needed to build the browser bundle. On
Linux, verify Chromium can create its sandbox under the host’s user namespace and
AppArmor policies.

Check the bundled renderer locally without credentials.

```sh
bun run build:canvas-browser
NODE_ENV=production bun run verify:canvas-renderer
```

Route traffic using `/health`. Monitor `/health/renderer` separately. A renderer failure
should leave editors connected. The renderer tests grouping and PNG export at startup
and repeats failed probes while idle. Check `canvas.browser.job` logs for timeouts,
queue rejections, memory pressure, and incomplete cleanup. One job runs and two can
wait. Investigate incomplete cleanup before gracefully restarting the worker.

## Offline edits and recovery

**Keep the tab open until edits sync.** If browser storage fails, download a copy before
navigating away. Clearing site data can destroy the only copy of unsynced work.

- **Pages** retain pending Yjs updates in IndexedDB. Reconnect to merge them. A full
  replacement or history restore starts a new generation. Older edits stay under
  **Page history → On this device** in the original browser. **Review copy** lets you
  open a separate page or download the draft. Dismissing the notice keeps the copy.
  Import downloaded files through **Pages → Recover drafts**.
- **Canvases** keep pending edits in the open tab. Reloading loses that queue. Use the
  separate local recovery copy to create a new drawing or download it. Restoring a page
  restores its canvas references only. Use [canvas history](mcp.md#restore-a-version)
  for the drawing itself.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `/health` fails | Database connectivity, lease renewal, competing workers, and failed saves |
| Editor cannot connect | Worker URL in the web build, TLS, [allowed origins](deployment.md#authentication-origins), matching secrets, sign-in, and current access |
| Missing collaborative state | Confirm the database target. Recover a separate copy or restore a complete backup. |
| Missing cursors | Test with two accounts. tldraw hides other sessions of the same user. |
| Uncertain page save | Inspect `[data-testid="document-status"]` and wait for `data-saved="true"` before reloading. |

For older images missing dimensions, run
`bun scripts/backfill-image-dimensions.ts --workspace "$WORKSPACE_ID"` against the
intended database and storage. Review the dry run before adding `--apply`. Each changed
page gains a revision. Rerun for skipped conflicts.

## Backups and database restore

1. Back up the entire database, including binary documents, native canvas rooms,
   projections, accounts, tasks, and history. Preserve private file storage too.
2. Before restoring, export newer work you need to keep, stop all writers, and preserve
   the current database. Restore with an app version compatible with the snapshot’s
   schema. Restore the matching private files under their original storage keys before
   reopening the app.
3. **Give the restored database a new collaboration URL** to isolate it from old browser
   caches. Configure a new worker hostname and rebuild Next with the matching URL.
   Reusing the old namespace can replay stale Yjs updates into restored documents.
4. Start one worker, check health, then start the app. Open a private attachment and
   verify edits survive a reload. Retain old drafts for manual recovery. Ordinary
   worker restarts keep the existing URL.
