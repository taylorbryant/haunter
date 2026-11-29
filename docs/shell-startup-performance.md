# Workspace shell startup performance

Measured November 29, 2026 against main `7b72eb6` (PR #198). Both revisions ran
as production Next.js builds from the disposable `preview:mcp-editor` host with
its 100-page interaction fixture, a local collaboration worker, and the same
Chromium. The candidate renders the sidebar with its data on the server, loads
the task date tooling on demand, and removes a redundant first-visit refresh.

## Results

The tables compare the original sidebar implementation at `9df23513` with main.
Values are medians of three cold Chromium contexts per route and revision, with
one excluded warmup, taken in alternating order on the same machine. Chromium
used a 1280 × 1000 viewport, fourfold CPU slowdown, 100 ms request latency,
4 Mbps download, and 1 Mbps upload over local HTTP/1.1. Each milestone is the
time from navigation until the element exists in the document, measured
independently of the others. Compressed JavaScript counts completed script
bodies within 2.5 seconds of the last milestone.

| Route                 | Measurement                   |     Main | Candidate |
| --------------------- | ----------------------------- | -------: | --------: |
| Home                  | Home heading visible          |   648 ms |    733 ms |
| Home                  | Page tree visible             | 3,195 ms |    755 ms |
| Home                  | Workspace name visible        | 3,239 ms |    779 ms |
| Home                  | Compressed JavaScript         |   530 kB |    446 kB |
| Home                  | API requests after navigation |       13 |        10 |
| Page (100 paragraphs) | Body editable                 | 4,722 ms |  4,774 ms |
| Page                  | Page tree visible             | 3,898 ms |    802 ms |
| Page                  | Workspace name visible        | 2,778 ms |    696 ms |
| Page                  | Compressed JavaScript         |   950 kB |    926 kB |
| Page                  | API requests after navigation |       15 |        12 |
| Tasks                 | First task row visible        | 3,503 ms |  3,042 ms |
| Tasks                 | Page tree visible             | 3,874 ms |  3,123 ms |
| Tasks                 | Compressed JavaScript         |   528 kB |    444 kB |
| Tasks                 | API requests after navigation |       11 |         8 |

Those rows describe a first visit in a fresh browser profile. A returning
browser already carries the device time zone cookie, which lets the server
render date-scoped lists:

| Route | Measurement            |     Main | Candidate |
| ----- | ---------------------- | -------: | --------: |
| Home  | Page tree visible      | 3,258 ms |    775 ms |
| Tasks | First task row visible | 1,197 ms |    964 ms |
| Tasks | Page tree visible      | 4,186 ms |  1,299 ms |
| Page  | Body editable          | 4,635 ms |  4,654 ms |

The page body became editable at the same time on both revisions across three
separate comparison runs (4,757 vs 4,676 ms, 4,635 vs 4,654 ms, and
4,785 vs 4,727 ms with the `?editorPerformance=1` mark). Home's heading
appeared about 85 ms later on the candidate because the server response grew
from 19 kB to 29 kB compressed with the sidebar data; the page tree it carries
appeared 2.4 seconds earlier.

## What changed

- **Server-rendered sidebar.** The layout starts the verified workspace's
  page tree, favorites, recent items, and workspace list in parallel. The tree
  and header share a streamed React Query snapshot. The workspace switcher
  streams separately and can recover through its client query. Home reuses
  the request's favorites and recent items while the page tree loads.
  [Layout](../app/(app)/layout.tsx) · [Shell data](../app/(app)/_shell-data.ts) ·
  [Sidebar](../components/workspace-sidebar.tsx)
- **Task date tooling loads on demand.** The Today list rendered the inline
  task composer, whose static import of chrono-node undid the lazy loading the
  create dialog already had, and every task row imported the calendar picker.
  Each workspace route downloaded about 74 kB of compressed JavaScript for date
  parsing and the calendar before any of it could be used. The composer now
  loads the parser when its input gains focus or receives text, and the due date
  picker loads its calendar body when a trigger is hovered, focused, or opened.
  Submission waits for the parser before saving the title and due date.
  A failed download preserves the draft for retry. The trigger chips and the
  composer input still render on the server.
  [Parser loader](../features/tasks/client/task-input-parser.ts) ·
  [Picker](../components/due-date-picker.tsx)
- **No first-visit route refresh.** Storing the device time zone cookie used to
  call `router.refresh()`, which re-rendered the whole route on the server during
  every first visit in a new browser even though the client had already fetched
  its date-scoped lists. The cookie is still written for later server renders.
  [Device time](../components/device-time-provider.tsx)

## Verification

- To isolate the page tree's effect on opening a note, two local production
  builds used the same disposable fixture with a 2,000 ms delay injected into
  the page-list query. Across three alternating requests per build after
  warmup, the median time to receive the note title in streamed HTML fell from
  2,023 ms at `9df23513` to 22 ms. The revised build streamed the tree at
  2,017 ms. Chromium also opened an editable note and recovered the workspace
  switcher after an injected server-side workspace-list failure.
- A browser run against the candidate preview confirmed the page tree, page
  titles, and workspace name in the server HTML; typing in the editor persisted;
  a task's due date picker opened with its calendar after loading three chunks on
  demand and applied **Tomorrow**; the Home composer highlighted a typed date
  phrase; and a fresh profile stored the time zone cookie without any
  server-component refresh of the route.
- `features/workspaces/tests/workspace-shell.test.ts` covers the dehydrated
  query keys and data for a member and the empty state without a verified
  membership or workspace.
- The full `bun beignet check` loop and both changed-source impact maps ran
  before handoff.

## Remaining costs

The 100-paragraph page still needs about 4.7 seconds to become editable under
this profile. JavaScript finished downloading by 2.4 seconds; the rest is
hydration, the document session grant, the collaboration connection, and the
editor mount. Every cold load also verifies the session twice through the auth
API without the cookie cache, and the notification center fetches a one-item
badge query and a thirty-item list. Those are candidates for a later pass.

## Repeating the measurement

Start two production previews from separate checkouts, for example
`bun scripts/preview-mcp-editor.ts --production --port-offset=-10` for main and
the default ports for the candidate, seed the interaction fixture with
`POST /test/interaction-fixture`, and open each route in a fresh browser context
with the throttling above. Record the first page-tree link, the workspace name,
and the route's own milestone independently. Add the `haunter_device_timezone`
cookie to compare returning visits.
