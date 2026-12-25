# Performance and browser checks

Measure the time to start editing, the response to input, and the durable save
separately. Use disposable data and production builds. Keep historical results in the
pull request with the commit, browser, device, network, cache state, sample count, and
range.

## Check a single build

After [local setup](../CONTRIBUTING.md#check-a-change), run these from the root.
On Linux, the preview needs an existing, writable `/private/tmp` directory.

```sh
bun run benchmark:documents
bun run benchmark:documents --sync --fixtures
bun --no-env-file scripts/preview-mcp-editor.ts --production
```

The first two commands exercise document processing, persistence, and synchronization.
The last starts a synthetic workspace with its own database, web app, and worker. Use
[fixture sign-in](http://127.0.0.1:8797/login) for the web app and the
[embedded host](http://localhost:8797/) for [MCP checks](mcp.md#verification).

After signing in, choose **Open the same page in Haunter**. Next to **Pages**,
open **More page actions → Recover drafts**. Select `1000-blocks.json` from the
`fixtureDirectory` printed by the second command, then **Recover as new pages**.

Run `bun run verify:workspace-scroll` in a second terminal. Stop the preview with Ctrl+C.

Append `?editorPerformance=1` to a page URL and reload in the foreground. Inspect User
Timing in the browser’s Performance panel.

| Measure | Interval |
| --- | --- |
| `haunter:navigation-to-editable` | Initial document navigation through editor readiness |
| `haunter:route-render-to-editable` | First editor render through readiness |
| `haunter:input-to-frame` | Input through two animation frames, a local responsiveness estimate |

Check a fresh browser profile, a new document in a warm profile, and a warm reload. Test
a normal page and a 1,000-block page. Type a unique marker, wait for
[durable persistence](collaboration.md#troubleshooting), reload, and verify the complete
content. Test canvas readiness, reconnection, and
[recovery](collaboration.md#offline-edits-and-recovery) separately.

## Compare two revisions

Use two checkouts with matching fixture helpers. Start each preview in its own terminal.
Run one benchmark at a time after both builds finish. Restart the previews between
comparisons to reset the data.

```sh
# Baseline checkout
bun --no-env-file scripts/preview-mcp-editor.ts --production --port-offset=10

# Candidate checkout
bun --no-env-file scripts/preview-mcp-editor.ts --production --port-offset=11

# Third terminal in the candidate checkout
bun scripts/benchmark-interactions.ts baseline=http://127.0.0.1:8807 candidate=http://127.0.0.1:8808
bun scripts/benchmark-page-creation.ts baseline=http://127.0.0.1:8807 candidate=http://127.0.0.1:8808
```

The [interaction runner](../scripts/benchmark-interactions.ts) measures typing and task
and page renames. The [creation runner](../scripts/benchmark-page-creation.ts) tests
**New page** and `/page` on desktop and mobile. Both verify persisted results, exclude
warmups, and alternate revisions. Set `BENCH_SAMPLES` for repeated runs or
`BENCH_PROFILE_DIR` to save warmup CPU profiles.

### HTTP/2 verification

For page creation over TLS, use a temporary local certificate valid for `127.0.0.1` and
`localhost`. Start the [proxy](../scripts/benchmark-http2-proxy.mjs) in another
terminal.

```sh
node scripts/benchmark-http2-proxy.mjs "$CERT" "$KEY" 3127:3107 1437:1407 3128:3108 1438:1408
```

Keep the same offsets and host URLs. Add `--https --tls-ca="$CERT"` to both preview
commands. For a self-signed local certificate only, prefix the creation benchmark with
`BENCH_ALLOW_SELF_SIGNED=1`. Confirm uncached app requests report `h2`.

## Keyboard and touch

- Tab to **Skip to content** and press Enter. Collapse the sidebar while focus is inside
  it and check focus returns to **Toggle Sidebar**.
- Open a dialog from a menu. Test Tab, Shift+Tab, nested pickers, and Escape. Check
  focus returns to the launcher after closing animations. Repeat inside the embedded
  host.
- Try a long task title on a narrow screen. Check the caret stays visible, Enter
  confirms composition before submitting, and **View task** focuses the new task.
- On a physical phone, test repeated Return, code indentation, zoom, rotation, and saved
  content after reload. Test keyboard and screen reader behavior on the intended device.
- When upgrading BlockNote, review [native input handling](../patches/README.md) and the
  `@blocknote/react` patch that groups viewport reads. Remove a patch when upstream
  covers it and verify multiple editors.

## Field measurements

Signed-in workspaces sample 10% of eligible loads on Vercel production by default and
zero elsewhere. Set `NEXT_PUBLIC_PERFORMANCE_SAMPLE_RATE` at build time to override the
rate. Hidden starts, Do Not Track, Global Privacy Control, embedded editors, public
pages, and local editor profiling are excluded.

For a local check, add `--measure-workspace` to the production preview command. Open a
page directly, edit it, and switch tabs. Expect one best-effort
`POST /api/performance/workspace` and a `workspace.performance` log entry. The sample
contains fixed labels and numeric measurements. Some metrics may be absent if the visit
ends early.

```sh
vercel logs --environment production --since 1h --query workspace.performance --limit 1000 --json |
  bun --no-env-file scripts/summarize-workspace-performance.ts --by-size
```

Compare p75 and sample counts by route, viewport, and document size. Shorten the window
if it hits the log limit. Correlate `server.startup` and `server.first-request` with
platform request metadata to identify cold starts. The first render sample ends after
authentication and membership checks. It can come from a warm process and excludes
streaming and browser work.
