# Deployment

Use [the local setup](../CONTRIBUTING.md#local-development) for development. Give every
preview its own database, worker, and secrets. The checked-in Fly configuration targets
production.

## Configure the app and worker

Start from [the environment template](../.env.example). Supply secrets at runtime.
Rebuild Next after changing any `NEXT_PUBLIC_` value.

| Setting | Value |
| --- | --- |
| `APP_URL` | Canonical public origin |
| `BETTER_AUTH_SECRET` | Same unique secret of at least 32 characters on both processes |
| `SQLITE_DB_URL` and `SQLITE_DB_AUTH_TOKEN` | Same persistent libSQL database and credentials |
| `RESEND_API_KEY` and `RESEND_FROM` | Resend key and verified sender for sign-in and invitations |
| `NEXT_PUBLIC_COLLABORATION_URL` | Public `wss://` worker URL at web build and worker runtime |
| `NEXT_PUBLIC_TLDRAW_LICENSE_KEY` | Production license for the web editor and worker previews |

Set `BOOTSTRAP_ADMIN_EMAIL` before the first administrator signs in to a fresh database.
Leave it unset on established deployments. Disable `DEVTOOLS_ENABLED` in production.

## Release

1. Verify the database target and take a
   [complete backup](collaboration.md#backups-and-database-restore). Apply the
   checked-in migrations with `bun beignet db migrate`.
2. [Replace the worker](collaboration.md#worker-deployment) before shipping web changes
   that depend on new document attributes, commands, or session checks. Confirm both
   health endpoints.
3. Run `bun run build` and `bun run start` for the web app. Keep the CI packaged Yjs
   check aligned with the Functions runtime in [vercel.json](../vercel.json).
4. Sign in, edit a page and a canvas, wait for saves, and reload. Check an invitation
   and a private upload if those providers changed.

## Authentication origins

Keep `APP_URL` canonical. Set `BETTER_AUTH_URL` only for a separate auth origin. Vercel
hosts are detected when system environment variables are exposed. Add extra hostnames in
`BETTER_AUTH_ALLOWED_HOSTS` and separate browser origins calling auth in
`BETTER_AUTH_TRUSTED_ORIGINS`.

Configure [MCP client and frame origins](mcp.md#connection-settings) separately. The
worker accepts `APP_URL` and any exact HTTP(S) origins in
`COLLABORATION_ALLOWED_ORIGINS`. Use comma-separated origins without paths or wildcards.
Restart the worker after changing its list.

## Optional services

- **Uploads** require persistent storage on serverless hosts. Set
  `BLOB_READ_WRITE_TOKEN` for Vercel Blob and include the stored files in backups.
- **Rate limits and live agent context** use `UPSTASH_REDIS_REST_URL` and
  `UPSTASH_REDIS_REST_TOKEN`. Without Upstash, rate limits are per process.
- **Workspace events** also need `REDIS_BROADCAST_URL` (Redis TCP/TLS) and a web build
  with `NEXT_PUBLIC_LIVE_UPDATES=true`. Match the web and worker settings. Isolate
  environments with distinct `REDIS_BROADCAST_PREFIX` and
  `UPSTASH_WORKSPACE_EVENT_PREFIX` values. The latter also scopes live context. The
  default stream limit is eight per user. Adjust
  `UPSTASH_WORKSPACE_EVENT_MAX_CONNECTIONS_PER_USER` as needed. Polling covers missed
  updates.

## Schedules and push

[vercel.json](../vercel.json) defines all cron paths and times. Set a random
`CRON_SECRET` of at least 16 characters. On another host, send authenticated GET
requests with `Authorization: Bearer <CRON_SECRET>` on the same schedule.

| Frequency | Work |
| --- | --- |
| Every five minutes | Due reminders and overdue tasks |
| Daily at 03:00 UTC | Unused OAuth client cleanup |
| Daily at 04:00 UTC | Abandoned recovery upload cleanup |

In-app notifications work without push. For device notifications, generate a VAPID pair
once with `bunx web-push generate-vapid-keys`. Set `WEB_PUSH_PUBLIC_KEY`,
`WEB_PUSH_PRIVATE_KEY`, and `WEB_PUSH_SUBJECT` (a contact `mailto:` URI). Changing the
public key requires resubscription on every device. Remove invalid subscriptions in
Settings.

## CLI releases

The [CLI](../packages/cli/README.md) has its own manifest, lockfile, and license. Use
Node 22 or later for the npm executable. Before publishing, bump the version in
`packages/cli/package.json` and check
[released client compatibility](mcp.md#cli-compatibility).

```sh
cd packages/cli
bun run check
bun run build:standalone
bun run verify:standalone
bun run verify:package
npm whoami --registry=https://registry.npmjs.org
npm pack --dry-run
```

Confirm the tarball contains only `dist/index.js`, `package.json`, `README.md`, and
`LICENSE`. Publish from `packages/cli` only. Verify the exact version.

```sh
version=$(node -p "require('./package.json').version")
npm publish --access public --registry=https://registry.npmjs.org
npm view "haunter@$version" version --registry=https://registry.npmjs.org
npx --yes "haunter@$version" --version
```
