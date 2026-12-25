# Architecture

Haunter runs a Next.js app and one persistent [collaboration worker](collaboration.md)
against the same libSQL database. The app serves the UI, HTTP API, and [MCP](mcp.md).
The worker synchronizes pages and canvases.

## Trace a request

1. Start in `app/` for the route or `features/<feature>/components/` for the UI. Feature
   queries and mutations live in `client/` within that feature. Shared clients live in
   the root [client directory](../client/).
2. Follow the feature’s contract and schemas to its route.
   [Server routes](../server/routes.ts) register each group. A route validates input and
   hands the work to a use case.
3. Use cases enforce policy and call ports through `ctx.ports`. Keep React, providers,
   and concrete adapters out of domain and use-case code. [Infra](../infra/) implements
   the ports. [Server wiring](../server/) supplies them.

```sh
bun beignet explain contract listNotifications --consumers
bun beignet explain route "GET /api/notifications" --flow
```

Keep tests in `features/<feature>/tests/`. Follow the
[registration checklist](../AGENTS.md#registration-is-explicit) for new artifacts. After
editing the [database schema](../infra/db/schema/), run `bun beignet db generate`,
review the SQL in [drizzle](../drizzle/), then run `bun beignet db migrate` against your
local database.

## Workspace access

Better Auth organizations are workspaces. A session’s active organization, a URL, or an
agent grant identifies the requested workspace. Only a current member row establishes
access. Pending invitations grant none.

[Request context](../server/context.ts) verifies the session and role before creating
tenant scope. [Agent execution](../server/agent-capabilities.ts) checks membership on
every workspace call. Verify membership before creating a service context on someone’s
behalf. Scope repository reads and writes to that verified tenant.

| Role | Access |
| --- | --- |
| Viewer | Read workspace content |
| Member | Also edit content |
| Admin or owner | Also manage members and invitations |

Test a known resource in a different workspace, a removed member, and a viewer
attempting a write. Check the same restrictions in embedded and agent flows. Public
shares use separate public reads.

## Search and live updates

The browser, embedded workspace, and `search_workspace` query saved page titles and
text, tasks, canvas titles, and visible shape text. Results exclude archived content and
detached drawings. Document-scoped embedded sessions cannot search a whole workspace.

Keep search projections in the same transaction as the source document.
[Canvas text extraction](../features/canvases/lib/search-content.ts) records text and
shape IDs, so search can jump to a match without rendering the drawing. SQLite matches
literal substrings case-insensitively for ASCII.

[Workspace events](deployment.md#optional-services) tell clients when to fetch fresh
lists, favorites, and notifications. Recheck access on reconnect and refetch missed
changes. Keep document edits on the worker’s WebSockets. Personal favorites and inbox
updates stay scoped to the acting user.
