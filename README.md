# T3 Deck

A zero-dependency, read-only **Obsidian Glass** live dashboard (sticky-note wall) for **T3 Code**. It monitors your local T3 SQLite projection store over Server-Sent Events (SSE) and visualizes working, waiting, unread, read, settled, and scheduled threads cleanly in real time.

![T3 Deck Obsidian Glass Wall](docs/screenshots/wall-dark.png)

| Slide-Over Thread Inspector | Light Theme · By Status Shelves |
| :---: | :---: |
| ![T3 Deck Thread Inspector](docs/screenshots/inspector-dark.png) | ![T3 Deck Light Theme By Status](docs/screenshots/status-light.png) |

*All screenshots above are generated from synthetic mock data.*

## Features

- **6 Color-Coded Sticky Note States**: Instant visual separation between **Attention** (amber/yellow), **Working** (cyan halo + live timer), **Done · Unread** (green halo), **Done · Read** (low-key charcoal/slate), **Settled / Snoozed** (collapsible tray), and **Archived**.
- **Status-Only Stable Ordering**: Notes stay anchored in place during streaming tokens, tool calls, or background turns, and only reorder when a thread changes status or pin state.
- **Obsidian Glass Studio UI**: Collapsible frosted-glass navigation rail (`[`), single-row header with live search (`/`), 3 wall groupings (**All Notes**, **By Status**, **By Project**), Dark/Light themes, optional sound/desktop transition alerts, and full `prefers-reduced-motion` support.
- **Physics-Driven Motion**: Interruptible two-tier FLIP transitions, CSS `linear()` damped springs, GPU-composited halos/sweeps, shared sliding indicators, and subtle cursor-reactive glass specular catchlight.
- **Deep Inspection Without Leaving the Wall**: Slide-over **Inspect** drawer (metadata, linked PRs/issues, plan checklist, subagents, turns, and message preview) plus a **Scheduled Tasks** drawer and one-click **Open ↗** deep-linking into T3 Desktop (`t3code://`), T3 Web, or Local Web.
- **Zero Runtime Dependencies**: Built purely on Node.js 22 built-ins (`node:http`, `node:sqlite`) and vanilla browser ES modules/CSS.

## Quick Start

### Option 1: Homebrew (macOS / Linux)

```bash
# Install from tap
brew install xxnian95/tap/t3-deck

# Launch in foreground and open browser
t3-deck --open
```

- Custom port: `t3-deck --port 3880 --open`
- Run as a background service (LaunchAgent on macOS / systemd on Linux):
  ```bash
  brew services start t3-deck
  brew services stop t3-deck
  brew services restart t3-deck
  ```
- Customize `PORT`, `HOST`, or `T3_HOME` for the service in `~/.homebrew/services/t3-deck.env`.
- Upgrade to the latest release: `brew upgrade xxnian95/tap/t3-deck`

### Option 2: npm / npx (macOS / Linux)

Requires **Node.js `>=22.5.0`** (for built-in `node:sqlite`):

```bash
# Run without global installation
npx t3-deck --open

# Or install globally
npm install -g t3-deck
t3-deck --open
```

### Option 3: Docker (GHCR Image or Docker Compose)

Pull and run the pre-built multi-arch (`linux/amd64`, `linux/arm64`) hardened image from GitHub Container Registry:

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

Or build and run locally via Docker Compose (`restart: unless-stopped`, auto-bootstraps with Docker Desktop):

```bash
./docker-deploy.sh
```

Useful Compose commands (from the repository root):

- Build & start (or rebuild after updates): `docker compose up -d --build`
- Follow container logs: `docker compose logs -f`
- Stop & disable auto-restart: `docker compose down`

> **How deep links work in Docker mode**: Because Linux containers cannot invoke your host OS desktop launcher directly, `POST /api/open` returns `{ ok: true, mode: "client", url: "t3code://..." }` and the browser triggers your host `t3code://` handler directly.

### Option 4: Native Node.js (macOS / Linux, from source)

Requires **Node.js `>=22.5.0`** (for built-in `node:sqlite`):

```bash
# Background launcher (macOS / Linux, opens browser automatically)
./start.sh

# Or run directly in foreground
npm start
```

- Start without opening a browser tab: `./start.sh --no-open`
- Stop background server: `./stop.sh`
- Custom port: `PORT=3880 ./start.sh`

### Option 5: macOS LaunchAgent (Native Auto-Start Without Docker, from source)

```bash
./install-launchagent.sh
```

Remove the LaunchAgent anytime:

```bash
./uninstall-launchagent.sh
```

## Configuration

Copy [`.env.example`](.env.example) to `.env` (optional) or export environment variables:

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3774` | Dashboard HTTP listen / host port |
| `HOST` | `127.0.0.1` (`0.0.0.0` in Docker) | Server bind address inside process |
| `T3_DECK_BIND` | `127.0.0.1` | Host interface mapped by Docker Compose (`127.0.0.1:3774:3774`) |
| `T3_HOME` | `~/.t3` (`/data/t3` in Docker) | Base T3 directory containing `userdata/statev2.sqlite` |
| `T3_DB_PATH` | `<T3_HOME>/userdata/statev2.sqlite` | Direct path override to SQLite DB |
| `T3_USERDATA_DIR` | `${HOME}/.t3/userdata` | Host userdata directory mounted `:ro` into Docker |
| `T3_REOPEN_ON_WAL_CHANGE` | `0` (`1` in Docker) | Reopen read-only handle when DB/WAL stats change across VirtioFS |
| `T3_DECK_NETWORK_MODE` | `bridge` | Docker Compose network mode (avoids extra bridge subnet allocation) |

## Keyboard Shortcuts

- `/` — Focus search
- `[` — Collapse / expand left sidebar rail
- `Esc` — Close drawer, close mobile sidebar, or clear search
- `1` / `2` / `3` — Switch between **All Notes**, **By Status**, and **By Project**

## Security & Privacy

- **Strictly Read-Only DB Access**: SQLite is opened with `{ readOnly: true }`, `PRAGMA query_only = ON`, and `PRAGMA temp_store = MEMORY`. Docker mounts `userdata` with `:ro`.
- **Hardened Container**: Runs with `read_only: true` root filesystem, `cap_drop: [ALL]`, `no-new-privileges:true`, and loopback-only binding (`127.0.0.1`) by default.
- **No Secret Leakage**: SQL queries explicitly omit sensitive columns (such as `webhook_token` and `webhook_secret` in `scheduled_tasks`).
- **Validated Open Target**: `POST /api/open` only accepts `{ target: "new" }` or an existing `threadId` present in T3's SQLite store.

## Development & Testing

```bash
# Syntax checks for server, client, and shell scripts
npm run check

# Run unit and synthetic SQLite + HTTP/SSE integration tests
npm test
```

#### Releasing

Pushing a version tag matching `v*` (matching `package.json`'s `version`) triggers [`.github/workflows/release.yml`](.github/workflows/release.yml) to verify checks/tests, create a GitHub Release, publish multi-arch images to `ghcr.io/xxnian95/t3-deck`, publish `t3-deck` to npm with provenance, and bump `xxnian95/homebrew-tap`.

## Architecture

- [`bin/t3-deck.mjs`](bin/t3-deck.mjs) — CLI entrypoint supporting flags (`--host`, `--port`, `--t3-home`, `--db`, `--open`, `--version`, `--help`)
- [`server.mjs`](server.mjs) — Native Node.js HTTP + SSE server and static asset handler
- [`lib/t3-store.mjs`](lib/t3-store.mjs) — Read-only SQLite store, status classification, unread tracking, and status-entry timestamp computation
- [`public/index.html`](public/index.html), [`public/app.css`](public/app.css), [`public/app.js`](public/app.js) — Obsidian Glass Studio frontend
- [`Dockerfile`](Dockerfile), [`compose.yaml`](compose.yaml), [`docker-deploy.sh`](docker-deploy.sh) — Hardened Docker Desktop deployment
- [`test/t3-store.test.mjs`](test/t3-store.test.mjs) — Unit, synthetic SQLite fixture, and HTTP/SSE integration test suite

## License

[MIT](LICENSE)
