# Gideon Dashboard

English | [简体中文](README.zh-CN.md)

A web dashboard for the Gideon honeypot (based on [beelzebub](https://github.com/mariocandela/beelzebub)). It provides:

- Attack analytics and event search
- A visual editor for service configs
- Rule-based alerting
- One place to set the LLM for every LLM-backed service

Built with Next.js 16, React 19, [shadcn/ui](https://ui.shadcn.com) and Recharts. The UI is available in English and Chinese (switch at the bottom of the sidebar; the browser language is used by default), with light and dark themes.

![Overview](docs/screenshots/en/overview.png)

## Features

### Monitoring

- **Overview**:
  - KPIs: total events, unique source IPs, login attempts, commands run and interactive sessions.
  - An attack timeline stacked by protocol.
  - Top source IPs, usernames, passwords, commands, HTTP paths, User-Agents and services hit. Clicking an entry opens it in event search.
  - Ranges of 1h, 24h, 7d and 30d, with a refresh every 15 seconds.
  - Stats are cached on the server and refreshed in the background, so the page loads instantly.
- **Events**: full-text search; filter by protocol, status and time range. Results are paged with a cursor. Click a row to see every field of the event.
- **Alerts**:
  - **Rules**: a rule combines conditions, a time window and a threshold.
    - Conditions can be equals, contains, regex, not empty and so on. All conditions must match.
    - Thresholds can be ≥, >, < or ≤. Use "less than" to catch a honeypot that has gone silent.
  - **Grouping and cooldown**: count per group, such as per source IP or per username. A cooldown stops repeat notifications.
  - **Background engine**: rules are evaluated on the server, so no browser tab needs to stay open. With Loki, rules are compiled straight into LogQL.
  - **Dry run**: preview the matching groups and sample events before saving.
  - **Channels**:
    - Generic webhook, with optional HMAC signing.
    - Feishu and DingTalk, both with signing.
    - WeCom, Slack, Discord and Telegram.

    Every channel has a "send test" button.
  - **History**: the last 500 alerts are kept, with the delivery result of each.
  - **Built-in presets**: successful login, payload download, high-frequency scan from a single IP, MCP tool call, and honeypot gone silent.

### Configuration

- **Services**:
  - Lists `services/*.yaml`.
  - Enable or disable a service. A disabled service is renamed to `.yaml.disabled`, because gideon only loads `.yaml` files.
  - Warns about port conflicts.
  - Create a service from a template, or delete one.
- **Service editor**: the form depends on the protocol (SSH, HTTP, TCP, TELNET or MCP). It covers:
  - Response rules, with regex validation and reordering. HTTP rules also have methods, status codes and headers.
  - The fallback response and TLS settings.
  - MCP tools and their parameters.
  - The LLM plugin.

  A live YAML preview sits beside the form. You can also switch to raw YAML editing, which keeps comments.
- **LLM**:
  - **Settings**: one place to set the provider, model, endpoint and rate limit for every LLMHoneypot service.
  - **Presets**: OpenAI, DeepSeek, Qwen, Kimi, OpenRouter and Ollama, plus a connection test.
  - **Applying changes**: on save, each service's YAML is edited in place. Comments and each service's own prompt are kept. You can mark a single service to keep its own settings.
  - **API key**: can be stored once in gideon's `.env` as `OPEN_AI_SECRET_KEY`, so it never appears in the service files.
- **Core config**: the logging, Prometheus, RabbitMQ and Beelzebub Cloud sections of `gideon.yaml`.
- **Apply & restart**: writes a trigger file, and the host restarts gideon. The web container never needs `docker.sock` (see [`deploy/`](deploy)).

## Screenshots

| Events | Services |
| --- | --- |
| ![Events](docs/screenshots/en/events.png) | ![Services](docs/screenshots/en/services.png) |
| **Service editor** | **Alerts** |
| ![Service editor](docs/screenshots/en/service-editor.png) | ![Alerts](docs/screenshots/en/alerts.png) |
| **LLM** | **Core config** |
| ![LLM](docs/screenshots/en/llm.png) | ![Core config](docs/screenshots/en/settings.png) |

> Screenshots use the built-in demo data.

## Data sources

The dashboard reads and writes gideon's files directly:

| What | Default path |
| --- | --- |
| Core config | `$GIDEON_DIR/configurations/gideon.yaml` (falls back to `beelzebub.yaml` if only that exists) |
| Service configs | `$GIDEON_DIR/configurations/services/` |
| Event log | `core.logging.logsPath` (relative to `$GIDEON_DIR`) |

Event analytics can come from either of two sources:

- **Log file** (the default):
  - Parses the JSON lines gideon writes (`msg: "New Event"`).
  - Reads only the last 64 MB of the file.
  - Best for low-traffic honeypots.
- **Loki** (recommended):
  - Turned on by setting `GIDEON_LOKI_URL`.
  - Stats, event search and alerts all run as LogQL queries, so they cover Loki's full retention period.
  - Requires a collector such as Alloy or Promtail to ship gideon's stdout to Loki.

If neither source has any events, the dashboard shows **demo data**, flagged in the page header.

## Quick start

Requires Node.js 22+ and pnpm.

```bash
cp .env.example .env.local   # set at least GIDEON_DIR and the login password
pnpm install
pnpm dev                     # development: http://localhost:3000
pnpm build && pnpm start     # production
```

## Docker

The simplest setup is to add the dashboard next to gideon's `docker-compose.yml`:

```yaml
  dashboard:
    build: ../gideon-dashboard
    environment:
      GIDEON_DIR: /gideon
      DASHBOARD_USER: admin
      DASHBOARD_PASSWORD: change-me
      DASHBOARD_DATA_DIR: /app/data
    volumes:
      - ./configurations:/gideon/configurations
      - ./logs:/gideon/logs
      - ./dashboard-data:/app/data
    ports: ["127.0.0.1:3000:3000"]
```

[`deploy/`](deploy) holds a fuller setup:

- `docker-compose.yml`:
  - Uses Loki as the data source.
  - Mounts the whole gideon directory, including `.env`.
  - Enables the restart trigger file.
- `gideon-restart.path` and `gideon-restart.service`: systemd units that watch the trigger file and recreate the gideon container, so changes to `.env` and the configs take effect.

Install the systemd units:

```bash
cp deploy/gideon-restart.* /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now gideon-restart.path
```

Change the paths in both units to match your deployment.

## Environment variables

| Variable | Description | Default |
| --- | --- | --- |
| `GIDEON_DIR` | gideon root directory (contains `configurations/`) | `./gideon` |
| `GIDEON_CORE_CONFIG` / `GIDEON_SERVICES_DIR` / `GIDEON_LOG_FILE` | Override individual paths | derived from `GIDEON_DIR` |
| `GIDEON_LOG_MAX_BYTES` | How many bytes from the end of the log file to read | `67108864` |
| `GIDEON_DEMO` | Set to `false` to never show demo data | `true` |
| `GIDEON_LOKI_URL` | Loki URL; when set, Loki is used as the data source | — |
| `GIDEON_LOKI_SELECTOR` | Stream selector for gideon's logs | `{container="gideon"}` |
| `DASHBOARD_USER` / `DASHBOARD_PASSWORD` | HTTP Basic auth credentials | — |
| `DASHBOARD_DATA_DIR` | Storage for alert rules, alert history and LLM settings | `./data` |
| `DASHBOARD_PUBLIC_URL` | Base URL for links in alert messages | — |
| `DASHBOARD_LANG` | Language of alert notifications and server messages: `en` or `zh` | `en` |
| `ALERTS_DISABLED` | Set to `true` to turn off the alert engine | — |
| `GIDEON_ENV_FILE` | gideon's `.env`; when set, the LLM API key is written there as `OPEN_AI_SECRET_KEY` | — |
| `GIDEON_RESTART_TRIGGER` | Trigger file that "apply & restart" writes | — |

See [`.env.example`](.env.example) for a complete example.

The variables used to be named `BEELZEBUB_*`. The old names still work as a fallback: each `GIDEON_*` variable is read first, then its `BEELZEBUB_*` counterpart.

## Alert webhook payload

A generic webhook receives this JSON (text follows `DASHBOARD_LANG`):

```json
{
  "title": "[Gideon Critical] Attacker logged in",
  "text": "… (the same plain-text message sent to IM channels)",
  "link": "https://dashboard.example.com/events?…",
  "test": false,
  "firedAt": "2026-01-01T00:00:00.000Z",
  "rule": {
    "id": "…", "name": "Attacker logged in", "severity": "critical",
    "description": "Protocol matches regex \"^(SSH|TELNET)$\" and Status equals \"Start\": count per Source IP in 5 min ≥ 1",
    "window": "5m", "thresholdOp": "gte", "threshold": 1, "groupBy": "SourceIp"
  },
  "groups": [{ "key": "45.135.232.18", "count": 3 }],
  "samples": [{ "DateTime": "…", "Protocol": "SSH", "SourceIp": "…" }]
}
```

If the channel has a secret, each request carries an `X-Gideon-Signature: sha256=<hex>` header: the HMAC-SHA256 of the request body. You can also add custom headers to a channel, such as an auth token.

## Security

- The dashboard can rewrite honeypot configs and the LLM API key. **Always set `DASHBOARD_USER` / `DASHBOARD_PASSWORD`**, and expose it only on a trusted network or behind a reverse proxy with HTTPS.
- Service file names must match `[A-Za-z0-9._-]+.yaml`, which blocks path traversal.
- Every write goes to a temp file first and is then renamed into place, so gideon never reads a half-written file.
- The web container needs no Docker access: restarts are handed to systemd on the host.

## Development

```bash
pnpm lint
pnpm i18n:check   # every Chinese UI string has an English translation
pnpm build
```

UI strings are written in Chinese and wrapped in `t()`; the Chinese text is the key and English lives in `src/lib/i18n/en/`. `?lang=en` or `?lang=zh` in any URL switches the language.

Without `GIDEON_DIR`, the dashboard uses `./gideon` in the project directory, which is git-ignored. Copy `configurations/` from the gideon repo into it for local testing.
