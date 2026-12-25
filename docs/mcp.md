# MCP integration

Open **Settings → Agents → Connect** to set up a client. Hosted clients use OAuth at
[Haunter’s MCP endpoint](https://www.haunter.app/mcp). Choose **Local bridge** for
clients that need it. After approval, test the connection by finding a page in an
approved workspace.

## Connection settings

| Setting | Use |
| --- | --- |
| `MCP_RESOURCE_URL` | Stable endpoint and exact OAuth audience. Defaults to `APP_URL` plus `/mcp`. Avoid redirects. |
| `MCP_ALLOWED_ORIGINS` | Extra exact browser client origins. Auth wildcards do not grant MCP access. |
| `MCP_UI_DOMAIN` | Stable HTTPS identity for the OpenAI sandbox. Use `https://mcp-ui.haunter.app` in production and a separate identity in tests. Match build and runtime. |
| `MCP_EMBED_ALLOWED_ORIGINS` | Include every required frame ancestor as an exact origin. Rebuild and redeploy Next after changes to update the `/embed` framing policy. |

The UI identity needs a DNS-style hostname that fits a 63-character sandbox label. Omit
credentials, port, path, query, and fragment. Haunter derives the exact sandbox origin
and declares `APP_URL` as a frame domain. Keep the app and MCP deployment on the same
registrable domain for OpenAI embedding. Save edits and export unsynced copies before
changing the identity, which can change the browser’s storage partition.

## Access and discovery

Use `tools/list` for the current connection’s tools and schemas. Get a `workspaceId`
from `list_workspaces`. Check
[permission profiles](../features/agents/permission-profiles.ts) and the
[capability catalog](../features/agents/capability-catalog.ts) when adding a tool.

| Hosted profile | Scope |
| --- | --- |
| View only | Search, read documents, files, history, tasks, and the connected user’s live context |
| View and edit | Also create and update content, upload files, and manage personal favorites |
| Full access | Also replace page bodies, delete blocks and shapes, move pages to Trash, restore versions, and permanently delete standalone tasks and canvases |

[The server](../server/remote-mcp.ts) rechecks the connection, workspace grant, current
membership, and resource access on each call. Agent Auth allows `list_workspaces`
without a `workspaceId` constraint so clients can discover IDs. Every other capability
requires a workspace-scoped grant. Deleting blocks or table rows and columns
through `edit_page_blocks` also requires `replace_page_content` access to that page.
Remove page tasks by deleting their source blocks. Only people can purge Trash.

After a schema change, run `bun run generate:agent-schemas` and commit
[the generated file](../lib/agent-schemas.generated.json). Run
`bun run check:agent-schemas` to verify it against the live registry.

## Edit a document

1. Use `search_workspace` to find a page, task, or drawing. Follow `nextCursor` for more
   results. Read the target with `read_page` in `blocks` format or `read_canvas`.
   Inspect the saved state before writing.
2. Pass its `revision` as `expectedRevision` to `edit_page_blocks` or `edit_canvas`. Use
   stable block or shape IDs. Sync pending edits before moving blocks. Markdown
   replacement creates new IDs and can lose rich content or task associations.
3. To embed a drawing, call `create_canvas_block` with the **page** revision. Use the
   returned `canvasId` and `canvasRevision` for drawing edits. Canvas reads and edits
   require the [worker](collaboration.md#worker-deployment).
4. On `REVISION_CONFLICT` or `CANVAS_REVISION_CONFLICT`, reread the target and reassess
   the edit. After a lost response or worker interruption, verify what committed before
   retrying.

For `attach_file_to_page` and `insert_canvas_image`, supply one host-provided `file`
with `download_url` and `file_id` or one `inlineFile` containing `name`, `mimeType`, and
standard base64 `data`. Remote downloads require public HTTPS and allow up to 10 MiB.
Inline inputs allow 2 MiB. Treat filenames and content as untrusted. Use
`list_page_attachments` and `read_page_attachment` for saved files and
`read_canvas_image` for a saved image.

## Restore a version

Inspect the saved version, then read the **current** document for its revision. Supply
that revision as `expectedRevision` and the chosen history ID.

| Document | Inspect | Restore |
| --- | --- | --- |
| Page | `list_page_versions` then `read_page_version` | `restore_page_version` with `versionId` |
| Canvas | `read_canvas` then `read_canvas` with `historyVersionId` | `restore_canvas_version` with `historyVersionId` |

To undo a restore, read the current revision again and restore the previous content.

- **Page** — The returned `versionId` identifies the version just applied. Call
  `list_page_versions` again, inspect the new snapshot with `cause: "restore"`
  using `read_page_version`, and restore that snapshot’s `versionId`.
- **Canvas** — Restore the `historyVersionId` returned by the first restore.
  `restoredHistoryVersionId` identifies the drawing just applied.

History retains up to 50 snapshots per document. Restore an archived page from Trash
first. Page restoration keeps the current title and hierarchy, reconciles tasks and
links, and leaves referenced drawings unchanged.
[Earlier local copies](collaboration.md#offline-edits-and-recovery) remain available in
the original browser.

## Context and embedded editing

For browser tabs, call `list_active_sessions` then `get_active_context` for the chosen
session. Ask which tab to use when ambiguous. Reports become stale after 45 seconds and
expire after two minutes. Check `selectionComplete` before acting. Selections can be
partial or unsaved. Match them against a fresh document read.
[Upstash REST](deployment.md#optional-services) stores temporary context independently
of live updates.

Hosts supporting MCP Apps, nested iframes, and a non-opaque UI origin can use
`open_haunter`, `open_haunter_editor`, and `open_haunter_canvas`. The panel can share
selections with future turns. Editing inside the panel requires a writable profile,
**Allow editing in the embedded editor**, and a writable workspace role. Keep this user
consent separate from agent tool grants.

The iframe redeems a single-use handoff with a proof secret within 60 seconds. The
resulting five-minute credential stays in memory. Requests use
`Authorization: HaunterEmbed` and omit cookies. Renewal needs a fresh handoff.
Disconnecting or reauthorizing invalidates existing sessions. Preserve the checks on
message origin, source, nonce, and request ID. Wait for saves before closing the panel.

## Verification

On Linux, make sure `/private/tmp` exists and is writable by your user.
Start `bun run preview:mcp-editor`, then open the
[disposable host](http://localhost:8797/). Pick the [checks](../package.json) for the
affected flows. Run the editor check last because it revokes the test connection.

```sh
bun run verify:mcp-navigation
bun run verify:mcp-tasks
bun run verify:mcp-canvas
bun run verify:mcp-appearance
bun run verify:mcp-editor
```

Restart for a fresh fixture. Test OAuth, framing, context, and teardown in the target
host. Update the UI resource URI when releasing changes to caching hosts.

## CLI compatibility

Keep [released contract fixtures](../features/agents/tests/cli-baselines.ts) immutable.
Run `bun run verify:cli-compatibility` from the root to check pinned npm releases
against a disposable server. It requires registry access. For a new supported release,
add its original schemas and package integrity, then extend the
[compatibility checks](../scripts/verify-cli-compatibility.ts) for new commands.
Preserve existing behavior or provide a migration path.
