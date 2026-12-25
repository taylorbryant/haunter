# Contributing to Haunter

## Local development

Use Bun 1.5.0. Install both the app and CLI dependencies so the root tests and type
check can load both packages.

```sh
git clone https://github.com/taylorbryant/haunter.git
cd haunter
bun install --frozen-lockfile
bun install --cwd packages/cli --frozen-lockfile
cp .env.example .env.local
```

Set `BOOTSTRAP_ADMIN_EMAIL` in `.env.local` to the address you’ll use for the first
sign-in. Keep the default local database and worker URL.

```sh
bun beignet db migrate
bun run dev
```

In a second terminal at the repository root, run `bun run dev:collaboration`. Keep both
processes running. Open [Sign in](http://localhost:3000/sign-in) and enter the six-digit
code printed in the web server terminal.

Already on the waitlist? Run `bun run bootstrap-admin --email owner@example.com` with
your local address, then sign out and back in.

## Check a change

Install `redis-server` on your PATH or set `REDIS_SERVER_BINARY`. Tests run a temporary
Redis instance. Install Chromium after installing or upgrading Playwright. On Linux, add
`--with-deps`. If Ubuntu 24.04 blocks Chromium’s sandbox, follow the
[AppArmor step in CI](.github/workflows/ci.yml) for the installed headless shell.
Keep Chromium’s sandbox enabled.

```sh
bunx --bun playwright install chromium --only-shell
bun beignet check
bun fmt --check
bun beignet map --changed --json
bun beignet map --changed --base origin/main --json
```

`bun beignet check` runs dependency checks, strict doctor, lint, type checking, and
tests. Run `bun fmt` to apply formatting. The two maps cover local changes and the
branch’s full impact.

## Find a reference

- [Architecture](docs/architecture.md) covers feature boundaries, permissions, and
  search. See [AGENTS.md](AGENTS.md) for generators and registration.
- [Deployment](docs/deployment.md) covers hosting, schedules, and
  [CLI releases](docs/deployment.md#cli-releases).
- [Collaboration](docs/collaboration.md) covers worker rollout, rendering, and recovery.
- [MCP](docs/mcp.md) covers agent access, the embedded editor, and client compatibility.
- [Performance](docs/performance.md) covers benchmarks, browser checks, and field
  measurements.

## Open a pull request

Describe the problem, what changes for users, and how you verified it. Include
screenshots for visible changes and list any checks you skipped. Update affected
[guides](content/guides/README.md) and [release notes](content/changelog/README.md) as
needed. Report bugs with steps to reproduce in
[Issues](https://github.com/taylorbryant/haunter/issues).
