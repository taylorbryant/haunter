# Workspace performance follow-up

Baseline [20c35fb](https://github.com/taylorbryant/haunter/commit/20c35fb). The
browser and fresh-process measurements below used synthetic accounts and
disposable databases. Only the Vercel function table reflects deployed traffic.

## Mobile reloads

On the third mobile reload, React reported error 418. An editor registered a
pending draft before the header hydrated. Although the registry hook subscribed
with a server snapshot, it returned live entries during hydration. That inserted
a saving label ahead of the button rendered by the server.

The hook now exposes an empty view through hydration and switches to the live
registry afterwards. [The regression test](../client/use-draft-registry.test.tsx)
checks that React preserves the original button and that the indicator appears
and clears with the draft. It failed against the original hook.

The [New page benchmark](../scripts/benchmark-page-creation.ts) passed on a local
production build with sampling forced on. The cold desktop and mobile runs each
had one warmup and three measured creations. A further two mobile creations
survived 16 reloads apiece with the expected title and body and no page errors.
This covers Chromium touch emulation at 390 × 844. Physical phones and Safari
remain untested.

## Reading field measurements

Vercel Speed Insights was unavailable on the current plan and the connected
Datadog RUM datasets returned no matching views for the previous seven days.
There is no historical field percentile to report. The following collection
starts when a build with these changes reaches production.

The signed-in workspace samples 10% of eligible document loads on Vercel
production by default and zero elsewhere. Set `NEXT_PUBLIC_PERFORMANCE_SAMPLE_RATE`
at **build time** to override this, with `0` to disable or `1` for a local test.
The production default comes from the server environment. To test with the
disposable workspace, run `bun --no-env-file scripts/preview-mcp-editor.ts
--production --measure-workspace`. This sets the sample rate to 1 for that
build and enables info logs. Navigate directly to a workspace page, edit it
and switch tabs. Look for a single successful request and a matching
`workspace.performance` log entry. A load that ends before the Web Vitals
module arrives can still report the measurements already available.

The browser skips hidden starts, Do Not Track, Global Privacy Control, embedded
editors, public views and local `?editorPerformance=1` profiling.

- The entry route and viewport width (below 768 px or wider) label the sample.
  TTFB comes from navigation timing. [Next.js Web Vitals](https://nextjs.org/docs/app/api-reference/functions/use-report-web-vitals)
  supplies LCP, INP and CLS when available. Separate soft navigations are
  excluded. Browsers without soft navigation support can include later
  interactions in the same document's INP.
- For a direct page or canvas load, the observer starts before the Web Vitals
  module downloads. It checks for a visible editable BlockNote element or
  tldraw drawing surface and waits another animation frame. It stops on
  navigation, success, hide or after 30 seconds.
  The block bucket reflects rendered blocks. Neither milestone checks a save.
- When the document first becomes hidden the browser makes one best-effort same-origin
  request to `POST /api/performance/workspace` without a referrer. Authentication
  and the user rate limit (12 per minute) apply. The validated sample contains
  only fixed labels and numbers. It excludes URLs, identifiers and content.
  Infrastructure can still attach ordinary request metadata to the log.

With the Vercel CLI linked to Haunter, use a bounded window within log
retention and keep info-level JSON logging enabled.

```sh
vercel logs --environment production --since 1h --query workspace.performance --limit 1000 --json |
  bun --no-env-file scripts/summarize-workspace-performance.ts
```

Add `--by-size` to the Bun command to split page samples by block bucket.
The result reports the nearest-rank p75 and observation count for each metric.
Missing values stay missing. If the query reaches its limit, shorten the
window. Compare like routes and widths across deployments. Check sample counts
before interpreting a change. Visits that end before hydration or delivery
can be missing entirely.

## Large-document rendering

The baseline used a production build with browser source maps enabled only in
the disposable copy. Chromium 159 ran over loopback HTTP/2 with TLS, 4× CPU
slowdown, 100 ms latency, 4 Mbps down, 1 Mbps up and a 1280 × 1000 viewport.
Three alternating fresh browser contexts per size loaded the interaction fixture
and a copy of the scroll fixture expanded to 1,000 paragraphs. Both used the
existing `haunter:navigation-to-editable` mark.

| Median with CPU sampling | 100 paragraphs | 1,000 paragraphs |
| --- | ---: | ---: |
| Longest main-thread task | 225 ms | 620 ms |
| Initial editor creation call | 32.5 ms | 33 ms |
| Samples attributed to two BlockNote viewport functions in that task | 84 ms | 336 ms |

In `@blocknote/react` 0.57.1, the keyboard hook in
`src/components/FormattingToolbar/useVirtualKeyboard.ts` alternates visual
viewport reads with writes to root CSS variables. A separate timeline experiment
read the viewport and scroll positions first, then published the same styles
and attributes. The only difference between paired loads was that operation
order in the disposable browser bundle.

| 1,000 paragraphs, three paired runs | Original | Grouped reads |
| --- | ---: | ---: |
| Longest task, median (range) | 552 ms (547–577) | 364 ms (361–371) |
| Navigation to editable, median | 4,650 ms | 4,460 ms |
| Style recalculations over 40 ms around mount | 6 | 3 |

Profilers add different overhead. Compare columns within each table. Grouping
reads cut the longest task by 34% and time to editable by about 4%. Haunter now
ships the grouped reads in a pinned Bun patch for `@blocknote/react` 0.57.1.
Review the keyboard hook when upgrading. Remove the patch if the upstream
implementation already groups reads. Repeat the timing comparison and check
the mobile keyboard, zoom, rotation, pull-to-refresh and multiple editors.

## Vercel function startup

Vercel Observability, production deployment of `20c35fb`, 2026-12-12
02:20–23:00 UTC, region `iad1`. Group function invocations by start type and
use function TTFB. These are backend requests, including background connections.

| Start type | Invocations | Median TTFB | p95 TTFB |
| --- | ---: | ---: | ---: |
| Hot | 10,946 | 53 ms | 95 ms |
| Prewarmed | 169 | 1,634 ms | 2,161 ms |
| Cold | 30 | 2,933 ms | 3,613 ms |

The API catch-all accounted for 95 of 199 prewarmed or cold invocations.
Broadcasts accounted for another 86, all HTTP 200. A stream's total duration
and CPU include work after the first byte. Use TTFB for the startup comparison.
The cold p95 peak memory was 291 MB of 2,048 MB provisioned. These observations
alone do not establish a benefit from more memory or a different region.

Five fresh local Node 24 processes per route served the production build with
SQLite, local Redis and a loopback adapter for the Upstash REST calls. Each
received three authenticated requests after Next reported ready. All returned
200. The table shows medians. The third request reused the same process.

| Route | First TTFB | Third TTFB | Provider import | Server setup |
| --- | ---: | ---: | ---: | ---: |
| Page read via API catch-all | 406 ms | 3 ms | 130 ms | 11 ms |
| Workspace broadcast | 417 ms | 11 ms | 126 ms | 11 ms |

On Vercel production the loader logs `server.startup` once per successful
initialization. `loaderAttempt` counts failed attempts plus the successful
one. Compare `providerImportMs` and `serverSetupMs` with the same request's
TTFB. Static imports, platform startup and handler work sit outside those
two durations.

With Devtools off, `providerTimings` breaks down setup and start by provider.
Each setup duration already includes its `configMs`. The `app-database` start
includes any readiness work still pending after auth and the server share a
database client. A failed provider emits `server.startup.failed` with its name,
phase and timing. The next request can retry initialization. With Devtools on,
look for lifecycle events in the providers watcher instead.

### Reading the first request

The first server-rendered request context also emits `server.first-request`
with route `render` and a category derived from the incoming headers. The
categories are `document`, `rsc` and `prefetch`. The render measurement ends
after authentication and membership lookup. It excludes subsequent data reads,
streaming and browser work. Use platform logs for deployment, region and cold
start classification. A first render in a module can reuse a warm server.

The catch-all API, broadcasts, private files and readiness routes each emit
one `server.first-request` event per loaded route module across HTTP methods.
The first handler to enter owns that sample, including when several requests
share a pending boot. The event reports the status or `threw: true`. It
contains no application identifiers, URLs, headers or error text. Builds and
previews skip both events. Use the existing Vercel request metadata on the
log entries to correlate them. One process can serve several routes, so
matching by time alone can pair the wrong requests.

```sh
vercel logs --environment production --since 1h --query server.first-request --json
vercel logs --environment production --since 1h --query server.startup --json
```

The timeline fields are millisecond offsets from the runtime clock origin.
Subtract offsets directly for durations. When the runtime provides
`timeline.timeOriginMs`, add it to an offset to compare that mark with
Vercel's request timestamp. Without this origin, use only relative durations.
The platform and application clocks may differ slightly.

| Interval | Interpretation |
| --- | --- |
| Request arrival to `nextRegisterAtMs` | Estimated time before the Next.js registration hook, when available. A negative value means registration preceded arrival. |
| `nextRegisterAtMs` to `firstImportAtMs` | Time until the first shared import marker. Can include idle time and framework work. |
| `firstImportAtMs` to `serverModuleAtMs` | Observed evaluation of the server dependency graph. Framework and chunk loading can begin before the marker. |
| `routeModuleAtMs` to `handlerAtMs` | Gap between route wiring and first handler entry. A preloaded route may sit idle here. |
| `loaderStartAtMs` to `serverReadyAtMs` | Boot on this attempt. Only the initiating request has these marks in its request event. |
| `contextStartAtMs` to `sessionResolvedAtMs` | Resolve credentials. Better Auth records the module load between `authImportAtMs` and `authImportedAtMs`, then the wait for initialization through `authReadyAtMs`. |
| `sessionResolvedAtMs` to `membershipResolvedAtMs` | Resolve the active tenant and check membership when required. |
| `handlerAtMs` to `handlerEndAtMs` | Time to return a Response or throw. Streaming, network delivery and browser rendering fall outside this interval. |

Use Vercel's start type to separate cold, prewarmed and hot invocations.
A first handler call can run in a warm instance. Exclude work before request
arrival when estimating user-visible cost. Leave missing stages unknown and
separate retries from first attempts. For example, a readiness request may
start the server before any session lookup. These clocks cannot isolate
platform provisioning from runtime initialization before the first hook.

For the first private file request, compare the start and end offsets for
`access` (page permission), `storageStat` (metadata) and `storageGet` (opening
the object). A 304 is a revalidation hit. A 200 returns a body. Originals
stream after the handler returns, so these marks exclude the transfer.

For a requested image width, `previewLookupStartAtMs` through
`previewLookupEndAtMs` measures the private preview lookup. A
`previewHitAtMs` mark means the page access check and original metadata
check both passed and the stored preview was used. Matching browser
validators skip the preview lookup entirely.

On a miss, the first reader generates the requested width. If the resized
image is smaller, Beignet schedules a private write after the response.
Subsequent reads can reuse it across server instances. A failed write
leaves the original intact and a later request can regenerate the preview.
The `attachment-previews/` prefix contains only derived objects and can
be cleared independently. The storage key and HTTP validator both use
the immutable source key, width and preview version. Bump that version
when changing the transformation.

For a production deployment, count `attachment.preview` events across
both cold and warm requests. Divide `hit` by `hit + generated` to measure
reuse of resized bodies. Report `revalidated` (304) and `original` (fallback)
separately. Group by width to compare variants. `durationMs` measures
the attachment handler through response construction, excluding transfer
and deferred storage writes. A `generated` event records a resize even if
the deferred write later fails.

When making a preview, `previewReadStartAtMs` follows any wait for a resize
slot and `previewReadEndAtMs` marks the end of the buffered read. From
`previewDecodeStartAtMs` the server loads the image library and inspects
metadata. Only a resize attempt records `previewResizeStartAtMs`. The
`previewEndAtMs` mark also covers fallback to the original if decoding fails.
