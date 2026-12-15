# T3 Deck

A zero-dependency, read-only **Obsidian Glass** live dashboard (sticky-note wall) for **T3 Code**. It monitors your local T3 SQLite projection store over Server-Sent Events (SSE) and visualizes working, waiting, unread, read, settled, and scheduled threads cleanly in real time.

![T3 Deck Obsidian Glass Wall](docs/screenshots/wall-dark.png)

| Slide-Over Thread Inspector | Light Theme · By Status Shelves |
| :---: | :---: |
| ![T3 Deck Thread Inspector](docs/screenshots/inspector-dark.png) | ![T3 Deck Light Theme By Status](docs/screenshots/status-light.png) |

*All screenshots above are generated from synthetic mock data.*

## Quick Start

Install and launch T3 Deck with Homebrew on macOS or Linux:

```bash
# Install from the tap
brew install xxnian95/tap/t3-deck

# Start in the foreground and open your browser
t3-deck --open
```

Manage T3 Deck as a background service (LaunchAgent on macOS or systemd on Linux):

```bash
brew services start t3-deck
brew services restart t3-deck
brew services stop t3-deck
```

Run on a custom port or upgrade to the latest release:

```bash
t3-deck --port 3880 --open
brew upgrade xxnian95/tap/t3-deck
```

To customize PORT, HOST, or T3_HOME for the background service, set them in ~/.homebrew/services/t3-deck.env and run brew services restart t3-deck.

## Features

- **6 Color-Coded Sticky Note States**: Instant visual separation between **Attention** (amber/yellow), **Working** (cyan halo + live timer), **Done · Unread** (green halo), **Done · Read** (low-key charcoal/slate), **Settled / Snoozed** (collapsible tray), and **Archived**.
- **Status-Only Stable Ordering**: Notes stay anchored in place during streaming tokens, tool calls, or background turns, and only reorder when a thread changes status or pin state.
- **Obsidian Glass Studio UI**: Collapsible frosted-glass navigation rail (`[`), single-row header with live search (`/`), 3 wall groupings (**All Notes**, **By Status**, **By Project** with horizontal/vertical orientation and optional no-wrap single-line scrolling), Auto/Light/Dark themes (follows system appearance with manual override), optional sound/desktop transition alerts, and full `prefers-reduced-motion` support.
- **Physics-Driven Motion**: Interruptible two-tier FLIP transitions, CSS `linear()` damped springs, GPU-composited halos/sweeps, shared sliding indicators, and subtle cursor-reactive glass specular catchlight.
- **Deep Inspection Without Leaving the Wall**: Slide-over **Inspect** drawer (metadata, linked PRs/issues, plan checklist, subagents, turns, and message preview) plus a **Scheduled Tasks** drawer and one-click **Open ↗** deep-linking into T3 Desktop (`t3code://`), T3 Web, or Local Web.
- **Zero Runtime Dependencies**: Built purely on Node.js 22 built-ins (`node:http`, `node:sqlite`) and vanilla browser ES modules/CSS.

## Other Installation Methods

### Docker (GHCR Image or Docker Compose)

Pull and run the pre-built multi-arch (linux/amd64 and linux/arm64) hardened image from GitHub Container Registry:

```bash
docker run -d \
  --name t3-deck \
  --restart unless-stopped \
  --read-only \
  --cap-drop=ALL \
  --security-opt=no-new-privileges \
  --tmpfs /tmp:size=32m,noexec,nosuid \
  -p 127.0.0.1:3774:3774 \
  -v "${HOME}/.t3/userdata:/data/t3/userdata:ro" \
  ghcr.io/xxnian95/t3-deck:latest
```

Or build and run locally via Docker Compose (restart: unless-stopped, auto-bootstraps with Docker Desktop):

```bash
./docker-deploy.sh
```

Useful Compose commands from the repository root:

```bash
# Build and start (or rebuild after updates)
docker compose up -d --build

# Follow container logs
docker compose logs -f

# Stop and disable auto-restart
docker compose down
```

> **How deep links work in Docker mode**: Because Linux containers cannot invoke your host OS desktop launcher directly, POST /api/open returns a client URL payload (t3code://...) and the browser triggers your host t3code:// handler directly.

### Native Node.js (From Source)

Requires Node.js >= 22.5.0 (for built-in node:sqlite):

```bash
# Background launcher (macOS and Linux, opens browser automatically)
./start.sh

# Or run directly in the foreground
npm start
```

Additional source-mode controls:

```bash
# Start without opening a browser tab
./start.sh --no-open

# Run on a custom port
PORT=3880 ./start.sh

# Stop background server
./stop.sh
```

### macOS LaunchAgent (From Source)

```bash
./install-launchagent.sh
```

Remove the LaunchAgent anytime:

```bash
./uninstall-launchagent.sh
```

## Multi-Machine Setup (Remote Environments)

If you use T3 Connect to link two machines (for example laptop and studio-mac), T3 Deck can aggregate remote machines into one live sticky-note wall while keeping Open ↗ deep links working through your local T3 Desktop app.

1. Start T3 Deck on the remote machine (reachable over LAN, Tailscale, or an SSH tunnel) with an optional read-only Bearer token:

```bash
T3_DECK_TOKEN="replace-with-random-token" t3-deck --host 0.0.0.0 --port 3774
```

2. Configure your local hub via ~/.t3-deck/remotes.json (or pass --remote / T3_REMOTES):

```json
[
  {
    "name": "studio-mac",
    "url": "http://studio-mac.local:3774",
    "token": "replace-with-random-token"
  }
]
```

Or pass remotes directly on launch:

```bash
t3-deck --remote "studio-mac=http://studio-mac.local:3774" --open
```

For Docker Compose deployments, [compose.yaml](compose.yaml) also provides an optional `spoke` profile (auto-enabled by [docker-deploy.sh](docker-deploy.sh) when `T3_DECK_SPOKE_TOKEN` is set) so a host can keep its unauthenticated browser hub strictly on loopback (`127.0.0.1:3774`) while exposing a separate Bearer-authenticated local-only spoke container on port `3775`.

When multiple environments are active, the left sidebar displays an Environments section with live online/offline indicators, each note shows its machine badge, and clicking Open ↗ launches the remote thread directly inside T3 Desktop over T3 Connect.

## Configuration

Copy .env.example to .env (optional) or export environment variables:

| Variable | Default | Description |
|---|---|---|
| PORT | 3774 | Dashboard HTTP listen / host port |
| HOST | 127.0.0.1 (0.0.0.0 in Docker) | Server bind address inside process |
| T3_DECK_BIND | 127.0.0.1 | Host interface mapped by Docker Compose (127.0.0.1:3774:3774) |
| T3_HOME | ~/.t3 (/data/t3 in Docker) | Base T3 directory containing userdata/statev2.sqlite |
| T3_DB_PATH | userdata/statev2.sqlite under T3_HOME | Direct path override to SQLite DB |
| T3_USERDATA_DIR | ${HOME}/.t3/userdata | Host userdata directory mounted :ro into Docker |
| T3_REOPEN_ON_WAL_CHANGE | 0 (1 in Docker) | Reopen read-only handle when DB/WAL stats change across VirtioFS |
| T3_DECK_NETWORK_MODE | bridge | Docker Compose network mode (avoids extra bridge subnet allocation) |
| T3_ENV_NAME | settings.json environmentName or Local | Display name shown for this machine in multi-environment mode |
| T3_DECK_TOKEN | unset | Optional Bearer token required on /api/* when exposing T3 Deck on LAN or Tailscale |
| T3_REMOTES | unset | Comma-separated Name=URL specs or JSON array of remote T3 Deck instances |
| T3_REMOTES_FILE | ~/.t3-deck/remotes.json | Path to JSON config listing remote T3 Deck instances |
| T3_DECK_SPOKE_BIND | 127.0.0.1 | Host interface mapped by the optional Compose `spoke` profile (`t3-deck-spoke`) |
| T3_DECK_SPOKE_PORT | 3775 | Host port mapped by the optional Compose `spoke` profile (`t3-deck-spoke`) |
| T3_DECK_SPOKE_TOKEN | unset | Required Bearer token when running `t3-deck-spoke`; auto-enables `spoke` in `docker-deploy.sh` |

## Keyboard Shortcuts

- `/` — Focus search
- `[` — Collapse / expand left sidebar rail
- `Esc` — Close drawer, close mobile sidebar, or clear search
- `1` / `2` / `3` — Switch between **All Notes**, **By Status**, and **By Project**

## Security & Privacy

- **Strictly Read-Only DB Access**: SQLite is opened with `{ readOnly: true }`, `PRAGMA query_only = ON`, and `PRAGMA temp_store = MEMORY`. Docker mounts `userdata` with `:ro`.
- **Hardened Container**: Runs with `read_only: true` root filesystem, `cap_drop: [ALL]`, `no-new-privileges:true`, and loopback-only binding (`127.0.0.1`) by default.
- **No Secret Leakage**: SQL queries explicitly omit sensitive columns (such as `webhook_token` and `webhook_secret` in `scheduled_tasks`).
- **Validated Open Target**: `POST /api/open` only accepts `{ target: "new" }` or an existing local or connected remote `threadId` (never arbitrary URLs).

## Development & Testing

```bash
# Syntax checks for server, client, and shell scripts
npm run check

# Run unit and synthetic SQLite + HTTP/SSE integration tests
npm test
```

#### Releasing

Pushing a version tag matching v* (matching package.json version) triggers [.github/workflows/release.yml](.github/workflows/release.yml) to verify checks and tests, create a GitHub Release, publish multi-arch images to ghcr.io/xxnian95/t3-deck, bump xxnian95/homebrew-tap, and publish to npm when NPM_TOKEN is configured.

## Architecture

- [bin/t3-deck.mjs](bin/t3-deck.mjs) — CLI entrypoint supporting flags (--host, --port, --t3-home, --db, --env-name, --remote, --remotes-file, --token, --open, --version, --help)
- [server.mjs](server.mjs) — Native Node.js HTTP + SSE server, optional Bearer auth, and static asset handler
- [lib/t3-store.mjs](lib/t3-store.mjs) — Read-only SQLite store, status classification, unread tracking, and status-entry timestamp computation
- [lib/remote-hub.mjs](lib/remote-hub.mjs) — Multi-source SSE aggregator, remote detail proxy, and snapshot merger
- [public/index.html](public/index.html), [public/app.css](public/app.css), [public/app.js](public/app.js) — Obsidian Glass Studio frontend
- [Dockerfile](Dockerfile), [compose.yaml](compose.yaml), [docker-deploy.sh](docker-deploy.sh) — Hardened Docker Desktop deployment
- [test/t3-store.test.mjs](test/t3-store.test.mjs), [test/cli.test.mjs](test/cli.test.mjs), [test/remote-hub.test.mjs](test/remote-hub.test.mjs) — Unit, CLI, remote aggregation, synthetic SQLite fixture, and HTTP/SSE integration test suites

## License

[MIT](LICENSE)
