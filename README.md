<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/braid-banner-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/brand/braid-banner-light.png" />
    <img alt="Braid — Local-First AI Conversation Hub" src="docs/brand/braid-banner-light.png" width="100%" />
  </picture>
</p>

# Braid

**A 100% local-first, open-source AI conversation hub** that connects your chats across **ChatGPT, Codex, Claude Chat, Claude Code, Claude Duet, Grok Bot, Gemini, Cursor, and Antigravity**.

Stop forgetting which AI app had that conversation, stop copy-pasting `handover.md` files between tools, and put multiple AI harnesses to work together in one local workspace.

* **100% Local & Private:** Everything lives in `~/.braid/braid.db` (SQLite WAL + `FTS5` + `sqlite-vec`). Zero cloud servers, zero accounts, zero API keys, zero local LLM runtime (no Ollama required).
* **Single-Command Install:** Built in TypeScript / Node.js (`npm` workspaces) — no Docker, no Python virtualenvs, no external database setup.
* **MIT Licensed:** Free to run locally, fork, and extend with new harness adapters.

---

## What Braid Does

### 1. Unified Search Across Every AI Harness
Hybrid full-text (`FTS5` BM25) + vector (`sqlite-vec`) search merged with Reciprocal Rank Fusion (RRF) across all your installed harnesses, served in a fast keyboard-first UI at `http://127.0.0.1:7337` (`⌘K`), via CLI (`braid search`), and via MCP (`search_threads`).

### 2. Seamless Cross-Harness Handoffs & Thread Lineage
Start exploring an idea in Gemini or ChatGPT, refine it in Claude, and pull it straight into Antigravity, Cursor, or Claude Code to build:
* Just say **"Check Braid for my Gemini idea"** or **"Save this to Braid"** — no manual URIs or harness names needed.
* **Zero-summarizer 3-branch handoff (`get_handoff`):** returns your explicit LLM-authored checkpoint if one exists, all raw turns for short threads, or opening + closing turns for long threads with on-demand Tier-2 drilldown (`search_in_thread`, `get_turns`).
* **Automatic Thread Lineage:** tracks `continued_in`, `branched_from`, `references`, and `collaborates_with` edges across harnesses.

### 3. Shared Rooms & Automated Multi-Harness Debate
Put two or more AI harnesses to work on the same problem inside a shared Braid Room (`room://<slug>`):
* **Mode A — Manual Ping-Pong (All Desktop Apps + Gemini Mac):** Ask Claude Chat to start a room, let ChatGPT / Cursor / Antigravity critique via MCP (`read_room` / `post_to_room`), and let **Gemini macOS App** join via the mirrored Folder Bridge (`~/braid/bridge/rooms/`).
* **Mode B — Automated Multi-Round CLI Debate:** Run hands-off debates directly from `http://127.0.0.1:7337 → Shared rooms` using the local CLIs already authenticated on your machine (`claude`, `codex`, `agy`, `cursor-agent`, `gemini`) in safe, read-only, ephemeral mode:
  * **Round 1:** Independent parallel proposals (no groupthink)
  * **Rounds 2..N:** Anti-sycophancy cross-critique reading all prior posts
  * **Final Synthesis:** Automatically saved as a searchable Braid Consensus Checkpoint ready to pull into your coding harness.

### 4. Autonomous Relays (Design → Build → Test → Review → Sign-off)
Chain `1..N` AI harnesses sequentially inside a real local repository until a user-defined Definition of Done is signed off (`VERDICT: APPROVED`) or a hard cycle cap (`1–10`) is reached:
* **Custom N-Stage Pipelines & 1-Click Presets:** Start with **Build → PR Review** (`Claude Code [write] → Antigravity [read-only]`), **Full Release Pipeline** (`Architect [Cycle 1 only] → Builder → QA & Edge Tests → Release Sign-off`), or define any sequence across `Claude Code`, `Antigravity`, `Codex`, `Cursor`, and `Gemini CLI` with explicit per-stage `write` vs `read-only` permissions.
* **Link Existing Threads & Native Session Resume:** Don't start from scratch — bind any stage to an existing Braid conversation (e.g., your ongoing Claude Code build thread for Stage 1 and your existing Antigravity review thread for Stage 2). Braid auto-fills `Repo path`, creates `collaborates_with` lineage edges between the linked threads, resumes native CLI sessions (`--resume` / `exec resume`) with automatic fallback to Braid handoff context, and injects each peer stage's thread brief so both harnesses immediately share context.
* **Automated Verification Gate:** Configure an optional command (e.g., `npm test`) that Braid executes after every write stage. If verification fails, Braid automatically blocks premature `APPROVED` verdicts and sends the failure output back to the Builder.
* **Live Barge-In Steering & Hybrid Checkpoint Listener:** Steer any active or paused Relay mid-flight from the Braid UI **or directly from Claude Code / Antigravity / Cursor / ChatGPT via MCP (`post_to_relay`)**. Enable **Listening for checkpoints** on a Relay so saving a normal Braid checkpoint from a linked thread or repo automatically wakes up the next stage.
* **Auto Sign-Off Checkpoint:** When all reviewers emit `VERDICT: APPROVED` and tests pass, Braid records a searchable Production Sign-Off Checkpoint linked (`continued_in`) from every stage's existing thread.

---

## Supported Harnesses & Sync Modes

| Harness | Ingestion (IN) | Pull / Reference (OUT) |
| :--- | :--- | :--- |
| **Antigravity** | Automatic real-time file watcher (`~/.gemini/antigravity/brain/`) + optional MCP checkpoints | Local `stdio` MCP (`braid-mcp`) |
| **Claude Code** *(Desktop Code tab & `claude` CLI)* | Automatic real-time file watcher (`~/.claude/projects/`) + optional MCP checkpoints | Local `stdio` MCP (`braid-mcp`) |
| **Codex** *(CLI & ChatGPT Mac Codex sessions)* | Automatic real-time file watcher (`~/.codex/sessions/`) | Local `stdio` MCP (`braid-mcp`) |
| **Cursor** | Automatic read-only SQLite watcher (`state.vscdb`) + optional MCP checkpoints | Local `stdio` MCP (`braid-mcp`) |
| **Grok Bot** *(Personal Assistant & Routines)* | Automatic real-time watcher (`~/Library/Application Support/Grok Bot/sand-client-persistence/*.blob`) — bot transcripts + scheduled automations | Folder Bridge (`~/braid/bridge/`) & CLI via Bot Skill |
| **Claude Duet** *(Personal Assistant & Channels)* | Automatic real-time watcher (`~/Library/Group Containers/...aibo.macOS.../aibo-threads/*.json`) — channels + sub-threads | Folder Bridge (`~/braid/bridge/`) & CLI via Assistant Skill |
| **Gemini CLI** | Automatic file watcher (`~/.gemini/tmp/*/chats/`) | Local `stdio` MCP (`braid-mcp`) |
| **Claude Chat** *(`Claude.app` Chat tab)* | Explicit MCP checkpoints (*"Save this to Braid"*) + official export drop-folder | Local `stdio` MCP (`braid-mcp`) |
| **ChatGPT Chat** *(`ChatGPT.app`)* | Explicit MCP checkpoints + official export drop-folder | Local `stdio` MCP (`braid-mcp`) |
| **Gemini macOS App** *(Task mode)* | **Folder Bridge** (`~/braid/bridge/checkpoints/` & `rooms/inbox/`) + Google Takeout drop-folder | **Folder Bridge** (`~/braid/bridge/briefs/`, `rooms/`, `INDEX.md`) |

> **Why this hybrid model?** Local coding harnesses persist readable JSONL/SQLite transcripts on disk (so Braid indexes them passively), while cloud-backed consumer desktop apps store history on vendor servers (so Braid integrates via local `stdio` MCP checkpoints, the Folder Bridge, and official export archives — with zero browser extensions and zero scraping).

---

## Architecture

```text
  [ INGESTION ]                               [ SINGLE SHARED `braid` DAEMON ]                [ CONSUMPTION ]
                                              (127.0.0.1:7337, Bearer Token Auth)
  Passive File Watchers (Raw turns)
  • Antigravity, Claude Code, Codex,        ┌──────────────────────────────────┐     Thin `braid-mcp` Shims (stdio)
    Gemini CLI, Cursor (state.vscdb),    ──▶│        Canonical Graph DB        │ ◀── • Antigravity, Claude.app,
    Grok Bot (.blob), Claude Duet (JSON)    │   SQLite (WAL) + FTS5 + vec0     │       ChatGPT.app / Codex, Cursor
  Explicit Checkpoints & Rooms              │  ──────────────────────────────  │
  • MCP checkpoint_thread / post_to_room ──▶│  1. Raw Turns (indexed directly) │     Folder Bridge (Gemini Mac)
  • ~/braid/bridge/checkpoints & rooms      │  2. Explicit Checkpoints         │ ──▶ • ~/braid/bridge/briefs/*.md
                                            │  3. Lineage Edges + Shared Rooms │     • ~/braid/bridge/rooms/*.md
  Official Export Drop-Folder               │                                  │     • ~/braid/bridge/INDEX.md
  • ~/braid/imports/ (ChatGPT/Claude/    ──▶│  In-Process Local Embedder +     │
    Google Takeout ZIP/JSON)                │  Debate & Sequential Relay Engine│     Local Web UI (localhost:7337)
                                            └──────────────────────────────────┘ ──▶ • Search, Lineage & Open/Resume
                                                                                     • Shared Rooms & Auto-Relays
```

Each MCP-capable harness spawns a tiny, stateless `braid-mcp` `stdio` shim that forwards calls to the **single shared `braid` daemon** (auto-starting it if needed), preventing duplicate file watchers or SQLite write-lock contention.

---

## Prerequisites

* **Node.js 20+** (`npm` included — all dependencies are declared in `package.json` / `package-lock.json`; no Python or Docker required)
* **macOS** *(primary tested platform — Linux and Windows paths are also supported for core adapters and `localhost` UI)*
* **Optional for Mode B Auto-Debate:** Any combination of locally authenticated CLIs:
  * Claude Code CLI (`npm i -g @anthropic-ai/claude-code`, signed in via `claude auth login`)
  * Codex CLI (bundled automatically with `ChatGPT.app` on macOS, or `npm i -g @openai/codex`)
  * Antigravity CLI (`curl -fsSL https://antigravity.google/cli/install.sh | bash`, signed in via `agy`)
  * Cursor CLI (`curl https://cursor.com/install -fsS | bash`, signed in via `cursor-agent login`)
  * Gemini CLI (`npm i -g @google/gemini-cli`, via `GEMINI_API_KEY` or `GOOGLE_CLOUD_PROJECT`)

---

## Installation & Provisioning

### Step 1: Clone, Install & Build

```bash
git clone https://github.com/krishnakumar-tce/braid.git
cd braid
npm install
npm run build
```

### Step 2: Start the Braid Daemon & Local Web UI

```bash
npm start
```

Open **http://127.0.0.1:7337** in your browser. On startup, Braid automatically:
* Creates `~/.braid/braid.db` (SQLite WAL), `~/.braid/daemon.token` (`0600`), and `~/braid/bridge/` + `~/braid/imports/`.
* Begins indexing your local Antigravity, Claude Code, Codex, Gemini CLI, Cursor, Grok Bot, and Claude Duet transcripts in the background.

### Step 3: Print Your Machine-Specific Setup Snippets

Run the setup helper from the repo root to print ready-to-paste configs with your exact `node` and `braid-mcp` absolute paths:

```bash
node packages/daemon/dist/cli.js setup
```

> **macOS GUI App Tip:** Desktop apps launched from Dock/Spotlight often don't inherit Homebrew's `$PATH`. Always use the full path to `node` (e.g., `/opt/homebrew/bin/node`, which `braid setup` prints automatically).

### Step 4: Connect Your Harnesses

Replace `<NODE_PATH>` (e.g. `/opt/homebrew/bin/node`) and `<BRAID_REPO>` (e.g. `/path/to/braid`) using the output from Step 3. Passing `--harness <id>` and `BRAID_HARNESS` lets you say plain-English phrases like *"Save this to Braid"* without ever specifying the harness name.

#### Antigravity
Add to `~/.gemini/config/mcp_config.json` (merge under `"mcpServers"` if it already exists):
```json
{
  "mcpServers": {
    "braid": {
      "command": "<NODE_PATH>",
      "args": ["<BRAID_REPO>/packages/mcp-shim/dist/cli.js", "--harness", "antigravity"],
      "env": { "BRAID_HARNESS": "antigravity" }
    }
  }
}
```

#### Claude Code (`claude` CLI & `Claude.app` Code Tab)
Run one command in Terminal:
```bash
claude mcp add --scope user braid -- <NODE_PATH> <BRAID_REPO>/packages/mcp-shim/dist/cli.js --harness claude-code
```

#### `Claude.app` Chat Tab (Claude Desktop)
Add under `"mcpServers"` in `~/Library/Application Support/Claude/claude_desktop_config.json`, then quit (`⌘Q`) and reopen `Claude.app`:
```json
{
  "mcpServers": {
    "braid": {
      "command": "<NODE_PATH>",
      "args": ["<BRAID_REPO>/packages/mcp-shim/dist/cli.js", "--harness", "claude-chat"],
      "env": { "BRAID_HARNESS": "claude-chat" }
    }
  }
}
```

#### ChatGPT macOS App / Codex
Add to `~/.codex/config.toml`, then quit (`⌘Q`) and reopen `ChatGPT.app`:
```toml
[mcp_servers.braid]
command = "<NODE_PATH>"
args = ["<BRAID_REPO>/packages/mcp-shim/dist/cli.js", "--harness", "chatgpt"]
cwd = "<BRAID_REPO>"
enabled = true

[mcp_servers.braid.env]
BRAID_HARNESS = "chatgpt"
```

#### Cursor
Add under `"mcpServers"` in `~/.cursor/mcp.json`, then refresh MCP servers in **Cursor Settings → Tools & MCP**:
```json
{
  "mcpServers": {
    "braid": {
      "command": "<NODE_PATH>",
      "args": ["<BRAID_REPO>/packages/mcp-shim/dist/cli.js", "--harness", "cursor"],
      "env": { "BRAID_HARNESS": "cursor" }
    }
  }
}
```

#### Gemini macOS App (Connected Local Folders — No MCP Needed)
1. Open the **Gemini macOS App** and switch to **Task** mode.
2. Under **Connected Local Folders**, connect `~/braid/bridge`.
3. Gemini Mac can now read `INDEX.md`, `briefs/`, and `rooms/`, write checkpoints to `checkpoints/`, and reply to shared rooms in `rooms/inbox/`.

#### Grok Bot & Claude Duet (Auto-Synced + Optional Bot Skill)
* **Ingestion (IN) is 100% automatic:** Braid watches Grok Bot's plaintext `sand-client-persistence/*.blob` transcripts & scheduled automations and Claude Duet's Group Container `aibo-threads/*.json` channels & sub-threads in real time, preserving native bot/channel names and auto-linking sub-threads & routines via `branched_from`.
* **Context lookup (OUT):** Open `http://127.0.0.1:7337 → Connections → MCP & Bot setup` and copy the ready-to-paste **Bot Skill** snippet into any Grok Bot or Claude Duet bot's instructions so your bots can read `~/braid/bridge/INDEX.md` or run local `braid search` during chats and routines.

### Step 5 (Optional): Bulk-Import Past Cloud Chat History
Drop official export files into `~/braid/imports/` — Braid indexes all turns (with clickable `claude://` and `https://chatgpt.com/c/...` deep links) and moves processed files to `~/braid/imports/processed/`:
* **ChatGPT:** *Settings → Data controls → Export data* (ZIP or `conversations.json`)
* **Claude:** *Settings → Privacy → Export data* (ZIP or `conversations.json`)
* **Gemini:** *Google Takeout → My Activity → Gemini Apps* (JSON format)

---

## Everyday Usage

* **Search across all tools:** Open `http://127.0.0.1:7337` (`⌘K`) or ask any connected AI: *"Check Braid for my Redis caching chat."*
* **Save from cloud chat apps (or mirror to Gemini Mac):** Say *"Save this to Braid."*
* **Seamless handoff:** Say *"Pull my Gemini brainstorm about `<topic>` from Braid and let's start building it."* (Or click **Copy Pull Prompt** in `http://127.0.0.1:7337` for an exact `braid://t_...` reference.)
* **Multi-AI Shared Room (Mode A):** Ask Claude *"Start a Braid room called `pricing-idea` and post your proposal"*, then ask ChatGPT, Cursor, or Gemini Mac to read and critique it.
* **Automated Multi-AI Debate (Mode B):** Open `http://127.0.0.1:7337 → Shared rooms → + New room`, select your installed CLIs, and click **Create & start debate**.
* **Autonomous Cross-Harness Relay:** Open `http://127.0.0.1:7337 → Relays → + New relay`, pick a preset (like **Build → PR Review** or **Full Release Pipeline**), point it at your local repo, set your Objective + optional test command (`npm test`), and click **Create & run** — or steer mid-flight from any harness via MCP (`post_to_relay`).

---

## CLI Reference

```bash
npm start                                           # Start daemon + localhost:7337 UI
node packages/daemon/dist/cli.js status             # Check daemon health & indexed counts
node packages/daemon/dist/cli.js search "query"     # Hybrid search from your terminal
node packages/daemon/dist/cli.js setup              # Print machine-specific MCP & Bridge configs
node packages/daemon/dist/cli.js stop               # Stop the running daemon cleanly
```

---

## MCP Tools Reference (`braid-mcp`)

| Tool | Purpose |
| :--- | :--- |
| `search_threads` | Hybrid `FTS5` + `sqlite-vec` RRF search across all harnesses |
| `get_handoff` | Zero-summarizer 3-branch handoff (checkpoint → full raw → capped slice) + remembers pulled thread for auto-lineage |
| `get_turns` | Pull an exact verbatim turn slice `[start..end]` (Tier-2 drilldown) |
| `search_in_thread` | Hybrid search scoped inside a single thread |
| `checkpoint_thread` | Save a structured checkpoint (auto-stamps `BRAID_HARNESS`, auto-links `continued_from`, mirrors to `~/braid/bridge/briefs/`) |
| `link_threads` | Create explicit lineage edges (`continued_in`, `branched_from`, `references`, `collaborates_with`) |
| `list_rooms` | List active multi-harness collaboration rooms (`room://<slug>`) |
| `read_room` | Read posts in a shared room (with `since_seq` incremental polling) |
| `post_to_room` | Post a proposal, critique, counter, question, or synthesis into a shared room |
| `list_relays` | List autonomous sequential Relays (`relay://<slug>`), statuses, stages, and cycle counts |
| `read_relay` | Read a Relay's pipeline stages, git diff stats, verification outputs, and verdicts |
| `post_to_relay` | Barge in to steer a Relay mid-flight from any harness (with optional `trigger_next: true` baton handoff) |

---

## Security & Privacy

* **Localhost-only binding:** Binds strictly to `127.0.0.1:7337` with `Host` header validation.
* **Authenticated API:** All mutating and transcript-reading endpoints require a 256-bit local Bearer token (`~/.braid/daemon.token`, `0600`) or an `HttpOnly; SameSite=Strict` localhost session cookie.
* **Automatic secret redaction:** Common API key / token / private-key patterns are redacted before cross-harness handoffs are returned.
* **Read-only debate sandboxing:** Automated CLI debates execute in isolated temp directories with `--tools ""` / `--no-session-persistence` (Claude) and `--sandbox read-only --ephemeral` (Codex).
* **Safe launcher:** Native open/resume actions strictly allowlist URL schemes (`claude:`, `cursor:`, `codex:`, `grokbot:`, `aibo:`, `https:`) and use `execFile` with validated arguments (no shell injection).

---

## Development & Tests

```bash
npm run build       # Build all 5 workspace packages (@braid/core, adapters, web, daemon, mcp-shim)
npm run typecheck   # TypeScript strict check across all workspaces
npm test            # Run all unit & real stdio MCP end-to-end tests (Vitest)
```

### Repo Layout
```text
braid/
├── packages/
│   ├── core/        # SQLite WAL + FTS5 + sqlite-vec, RRF search, secret redactor, Bridge mirror, Rooms
│   ├── adapters/    # Pluggable HarnessAdapter parsers (Antigravity, Claude Code, Codex, Gemini CLI, Cursor, Grok Bot, Claude Duet, Bridge, Exports)
│   ├── daemon/      # Shared HTTP daemon, chokidar watchers, DebateManager CLI runner, safe launcher, CLI
│   ├── mcp-shim/    # Stateless thin `braid-mcp` stdio shim + daemon auto-starter
│   └── web/         # React + Vite localhost search, thread reader, lineage viewer, and live Rooms UI
├── LICENSE          # MIT
└── README.md
```

### Configuration Overrides (`~/.braid/config.json`)
You can customize port, bridge folder path (for example, pointing `bridgeDir` at a Dropbox/Google Drive/Git-synced folder), watch paths, or enabled adapters in `~/.braid/config.json`:
```json
{
  "port": 7337,
  "bridgeDir": "~/braid/bridge",
  "importsDir": "~/braid/imports",
  "redactSecrets": true
}
```

---

## Roadmap
* **Remote Streamable HTTP `/mcp`** over a personal tunnel (Tailscale Funnel / Cloudflare Tunnel) for cloud-hosted assistants and remote **Gemini Spark** connectors.
* **Cloud-Synced Folder Bridge** via Google Drive, Dropbox, or private Git for closed cloud agents like **Meta Muse**.
* **`braid connect`** interactive CLI wizard to auto-merge MCP configs across detected desktop apps.

## License

MIT — see [LICENSE](./LICENSE).
