# Gideon Dashboard

Dashboard for [Gideon](https://github.com/harperaa/gideon), the AI-powered deception honeypot.

| Start here | Learn more | Reference |
| --- | --- | --- |
| [Key features](#key-features) | [Why use it](#why-use-it) | [Configuration reference](#configuration-reference) |
| [Quick start](#quick-start) | [Feature details](#feature-details) | [API notes](#api-notes) |
| [Install](#install) | [Screenshots](#screenshots) | [Purging your own test data](#purging-your-own-test-data) |
| [Security](#security) | [Architecture](#architecture) | [Troubleshooting](#troubleshooting) |
| [Docker](#docker) | [Chinese UI](#chinese-ui) | [Development](#development) |

English | [简体中文](README.zh-CN.md)

A web dashboard for the Gideon honeypot. It provides:

- Attack analytics and event search
- A visual editor for service configs
- Rule-based alerting
- One place to set the LLM for every LLM-backed service

Based on [beelzebub-dashboard](https://github.com/haradakashiwa/beelzebub-dashboard) by haradakashiwa.

Built with Next.js 16, React 19, [shadcn/ui](https://ui.shadcn.com) and Recharts. The UI is in English; add `?lang=zh` to a URL for Chinese. It has light and dark themes, and the Overview and the service form fit phone screens.

![Overview](docs/images/dashboard-overview.png)

![Artifacts](docs/images/dashboard-artifacts.png)

## Key features

- **Overview**: totals, attack timeline, top attackers and a world map.
- **Global search**: one search bar filters every view.
- **Events**: every logged event, with filters and all its fields.
- **Sessions**: what each source IP did, from first connection to file upload.
- **Artifacts**: captured files with static analysis and a risk score.
- **Analyst**: gideon's AI verdicts on sessions, files and sandbox runs, and a box for questions.
- **ATT&CK and ATLAS**: filter sessions by tactic and technique, and see what any technique number means where it appears.
- **ATT&CK page**: a heatmap of the techniques seen, and sessions that look driven by an AI agent, with the reasons.
- **IR Notebook**: collect IPs, files, sessions and other indicators into investigations, with highlights, comments, notes, analyst answers and exports.
- **Alerts**: rules on the server that notify your chat or webhook.
- **Canaries**: fake secrets that tell you when someone uses them.
- **Live events**: new events as they happen, with optional voice alerts.
- **Exposure**: everything gideon listens on, with warnings for risky settings.
- **Share**: publish attackers' IPs and file hashes to AlienVault OTX or your OpenCTI server, or save them as STIX 2.1, after you check them.
- **Services and decoy content**: visual editors for the honeypot and its bait.
- **Infrastructure builder**: a whole decoy environment as one spec.
- **LLM**: one place to choose the model behind every LLM-backed service.
- **Core config**: gideon's own settings, checked before they are saved.
- **Documentation**: concepts, diagrams and a glossary inside the dashboard.

## Quick start

Requires Node.js 22+ and pnpm. [Install](#install) has the same steps in full, with checks.

```bash
cp .env.example .env.local   # set at least GIDEON_DIR and the login password
pnpm install
pnpm dev                     # development: http://localhost:3000
pnpm build && pnpm start     # production
```

Both servers listen on `127.0.0.1` only, unless you set `DASHBOARD_HOST` (see [Install](#install)).

The dashboard needs a login (see [Security](#security)). For local development without one, run `pnpm dev:local`, or set `DASHBOARD_ALLOW_NO_AUTH=1` in `.env.local` for `pnpm dev`. Both work on a loopback address only. `pnpm dev:data` generates synthetic data to look at.

## Install

These steps run the dashboard on the machine that runs gideon, reachable from that machine only. Run them in order, in one shell. Replace only the values written as `<...>`.

### 1. Check the prerequisites

| Needed | Version | Check |
| --- | --- | --- |
| Node.js | 22 or later (the Docker image and CI use 22) | `node --version` |
| pnpm | 9.12.1, set by `packageManager` in `package.json` | `pnpm --version`; install it with `npm install -g pnpm@9.12.1` |
| git, curl, openssl | any | `git --version` |
| [Gideon](https://github.com/harperaa/gideon) | running, with its directory on this machine | `ls <gideon directory>/configurations/gideon.yaml` |

The dashboard's user must be able to read gideon's `configurations/` and event log, and to write `configurations/` if you want to edit it in the browser.

The basic dashboard uses only these files. Each optional feature needs one more part of gideon, turned on in `gideon.yaml`:

| Feature | Dashboard variables | gideon's listener (default) | Settings under `core` in `gideon.yaml` |
| --- | --- | --- | --- |
| Live events | `GIDEON_LIVE_EVENTS_URL`, `GIDEON_LIVE_EVENTS_TOKEN` | `127.0.0.1:2113` | `tracings.liveEvents.enabled` |
| Questions to the analyst, "Re-run analysis" | `GIDEON_ANALYST_URL`, `GIDEON_ANALYST_TOKEN` | `127.0.0.1:2114` | `analyst.enabled` and `analyst.chat.enabled` |
| Sample upload | `GIDEON_UPLOAD_URL`, `GIDEON_UPLOAD_TOKEN` | `127.0.0.1:2116` | `artifacts.enabled` and `artifacts.upload.enabled` |
| Canaries | `GIDEON_CANARY_URL`, `GIDEON_CANARY_TOKEN` | `127.0.0.1:2117` | `canaries.enabled` and `canaries.api.enabled` |
| Loki as the data source | `GIDEON_LOKI_URL`, `GIDEON_LOKI_SELECTOR` | none: the address of your Loki | none |

Each token must equal the token gideon uses for that listener. By default, gideon reads it from the environment variable of the same name.

### 2. Get the code

```bash
git clone https://github.com/harperaa/gideon-dashboard.git
cd gideon-dashboard
pnpm install --frozen-lockfile
```

### 3. Create `.env.local`

This writes the three required variables and generates the password. Replace `<gideon directory>` with an absolute path first.

```bash
install -m 600 /dev/null .env.local
cat > .env.local <<EOF
GIDEON_DIR=<gideon directory>
DASHBOARD_USER=admin
DASHBOARD_PASSWORD=$(openssl rand -base64 24)
EOF
```

Show the password when you need it:

```bash
sed -n 's/^DASHBOARD_PASSWORD=//p' .env.local
```

For each optional feature you turned on in gideon, add its lines to `.env.local`. Leave out the others: a feature without its variables is off.

```dotenv
# Live events
GIDEON_LIVE_EVENTS_URL=http://127.0.0.1:2113
GIDEON_LIVE_EVENTS_TOKEN=<gideon's live events token>
# Questions to the analyst
GIDEON_ANALYST_URL=http://127.0.0.1:2114
GIDEON_ANALYST_TOKEN=<gideon's analyst token>
# Sample upload
GIDEON_UPLOAD_URL=http://127.0.0.1:2116
GIDEON_UPLOAD_TOKEN=<gideon's upload token>
# Canaries
GIDEON_CANARY_URL=http://127.0.0.1:2117
GIDEON_CANARY_TOKEN=<gideon's canary token>
# Loki instead of the log file
GIDEON_LOKI_URL=<http address of your Loki>
GIDEON_LOKI_SELECTOR={container="gideon"}
```

All other variables are in the [configuration reference](#configuration-reference).

### 4. Build and start

```bash
pnpm build
pnpm start
```

`pnpm start` keeps running in this shell and prints `Local: http://127.0.0.1:3000`. It listens on `127.0.0.1` only. Run step 5 in a second shell, in the same directory.

### 5. Verify

Without the login, the answer must be `401`:

```bash
curl -i http://127.0.0.1:3000/
```

With it, this must print `200`:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -u "admin:$(sed -n 's/^DASHBOARD_PASSWORD=//p' .env.local)" http://127.0.0.1:3000/
```

Then open <http://127.0.0.1:3000> in a browser on the same machine and log in as `admin`. The header must not say that the data is demo data. A `503` means that the login isn't set.

### If something fails

| You see | Cause | Fix |
| --- | --- | --- |
| `503` on every request | `DASHBOARD_USER` or `DASHBOARD_PASSWORD` is missing or empty | Set both in `.env.local`, then restart `pnpm start` |
| `401` again and again, with the right password | The server runs with other values | Restart it after every change to `.env.local`. Variables set in the shell win over the file: `unset DASHBOARD_USER DASHBOARD_PASSWORD`. In a password of your own, write `$` as `\$` and avoid `#`; in the user name, avoid `:` |
| `EADDRINUSE` | Port 3000 is taken | `PORT=3001 pnpm start`, and use port 3001 in step 5. `PORT` has no effect in `.env.local` |
| Demo data in the header | No events were found: the log is empty, somewhere else or not readable | Check `GIDEON_DIR`, or set `GIDEON_LOG_FILE` to the log's absolute path. Run the dashboard as a user who can read it. `GIDEON_DEMO=false` turns demo data off |
| No question box, upload button or Canaries tab | The URL or the token of that feature isn't set | Set both, then restart |
| The feature is there but answers with an error | gideon's listener is off or not reachable, or the tokens differ | Check the settings and the listener in step 1, and compare the tokens |

### Listen on another address

Only `DASHBOARD_HOST` changes the address, and only from the environment of the command, not from `.env.local`:

```bash
DASHBOARD_HOST=0.0.0.0 pnpm start
```

This serves plain HTTP on every IPv4 interface. **Read the [security deployment guide](docs/SECURITY-DEPLOYMENT.md) before you make the dashboard reachable from anywhere but localhost.** It keeps this address and puts an HTTPS proxy in front.

### With Docker instead

Do steps 1 to 3 without `pnpm install`, then run this instead of step 4. Replace `<gideon directory>` twice. It expects the log in `logs/` of that directory.

```bash
docker build -t gideon-dashboard:local .
docker run -d --name gideon-dashboard --restart unless-stopped \
  --env-file .env.local \
  -e GIDEON_DIR=/gideon -e DASHBOARD_DATA_DIR=/app/data \
  -v "<gideon directory>/configurations:/gideon/configurations" \
  -v "<gideon directory>/logs:/gideon/logs:ro" \
  -v gideon-dashboard-data:/app/data \
  -p 127.0.0.1:3000:3000 \
  gideon-dashboard:local
```

Verify it with step 5. Inside the container the server listens on `0.0.0.0`, because Docker can't forward to a container's own loopback. `-p 127.0.0.1:3000:3000` is what keeps it on localhost, so never shorten it to `-p 3000:3000`. `127.0.0.1` in a `GIDEON_*_URL` means the container itself here; use an address of gideon that the container can reach. For Compose, see [Docker](#docker).

## Security

Read the [security deployment guide](docs/SECURITY-DEPLOYMENT.md) before you deploy: private network access, secrets, container hardening and a checklist. To report a vulnerability, see [SECURITY.md](SECURITY.md).

<details>
<summary>How the dashboard protects itself</summary>

- The dashboard can rewrite honeypot configs and the LLM API key, so it is never served without a login. **Until both `DASHBOARD_USER` and `DASHBOARD_PASSWORD` are set, every request except static build assets gets a 503**, and the server logs a warning when it starts.
- `pnpm dev` and `pnpm start` listen on `127.0.0.1` only. Any other address has to be set with `DASHBOARD_HOST`.
- Expose it only on a trusted network or behind a reverse proxy with HTTPS. The Docker image listens on `0.0.0.0` inside its container, and `deploy/docker-compose.yml` publishes the port on the host's `127.0.0.1` only; put a private-network proxy in front.
- `DASHBOARD_ALLOW_NO_AUTH=1` opens the dashboard without a login, for local development only. It works only under `pnpm dev`, only on a loopback address and only while no login is set. On any other address every request gets a 503, and the server logs a warning. A production build ignores it and logs a warning.
- Request bodies:
  - A request with a body but without the right login is refused (401) from its headers alone. Its body isn't read into memory.
  - After login, sample uploads may be up to 10 MiB and all other requests up to 4 MiB (413 above that). A body must declare its `Content-Length` (411 otherwise).
  - This runs in the Next.js server itself, before Next.js reads the body (`src/lib/server/body-gate.ts`). `node scripts/measure-body-gate.mjs` measures it on a production build.
- The dashboard has no WebSocket route. `pnpm start` and the Docker image refuse every upgrade request with a 400 and close the connection, also while the server is still starting (`scripts/close-upgrades.mjs`).
- Service file names must match `[A-Za-z0-9._-]+.yaml`, which blocks path traversal.
- Every write goes to a temp file first and is then renamed into place, so gideon never reads a half-written file.
- The web container needs no Docker access: restarts are handed to systemd on the host.

</details>

## Why use it

<details>
<summary>What each main feature is, and why it matters to an analyst</summary>

### Sessions

- **What it is**: every source IP, ranked by an interest score, with a timeline of what it did on each service.
- **Why it matters**: you see who got furthest and what they did next, without piecing single log lines together.

![Sessions](docs/images/dashboard-sessions.png)

### ATT&CK page

- **What it is**: a matrix of the MITRE ATT&CK and MITRE ATLAS techniques seen in your sessions, coloured by the number of sessions, and a list of sessions that may have been driven by a language model (an "AI agent").
- **Why it matters**: you see which techniques are used most and open their sessions with one click. The AI view helps you find a new kind of attacker. It is a heuristic: it gives a confidence and its reasons, never a verdict.

<!-- Screenshot to add: docs/images/dashboard-attack.png (the ATT&CK page) -->

### Static analysis of captured files

- **What it is**: gideon's report on a captured file: file type, hashes, entropy, strings, indicators (IOCs), and a risk score with the reasons for it. **Re-run analysis** asks gideon to analyse a stored file again.
- **Why it matters**: you can decide which files deserve a closer look, and take hashes and indicators to other tools, without opening or running anything.

### Analyst

- **What it is**: one list of everything gideon's language model analysed (sessions, files and sandbox runs), with risk, static score, summary and intent.
- **Why it matters**: you can start with the high-risk entries. The model has read attacker input, so treat its verdicts as a lead and not as proof.

### IR Notebook

- **What it is**: a notebook of named investigations. The **+** beside an IP, session, event, file, hash, URL, command, credential, canary or ATT&CK or ATLAS technique adds it to one, and the star on a session or event bookmarks it for later.
- **Why it matters**: the evidence, your notes, a timeline and the analyst's answers for one incident stay together after the log has rotated, and the indicators are ready to hand over.

<!-- Screenshot to come: docs/images/dashboard-notebook.png -->

### Canary events

- **What it is**: a canary is a fake secret you plant in bait. When someone uses it, Events shows a red "Canary used" badge, and the event says which canary it was, where you placed it, where it was used and how often.
- **Why it matters**: nobody has a legitimate reason to use one, so it links whoever read the bait to a later login or request.
- **Severity in Events** is set by gideon: `high` while all uses come from one session and one address, `critical` once the canary is used from another session or address. An SSH or Telnet login attempt and the session it opens count as two. Prompt bait, a planted instruction for language models, is always `high`.
- **Severity in Alerts** is set by your rule. The built-in "Canary used" preset is critical from the first use; add it on the Alerts page. Prompt bait has its own preset, a warning. A critical rule about used canaries also only warns when prompt bait alone makes it fire, unless the rule has a condition on the canary type.

### Documentation and its chat

- **What it is**: a page in the dashboard with concepts, diagrams, walkthroughs and a glossary of every label. Its chat answers questions about the page through gideon's analyst API. It is behind the dashboard's login and rate-limited.
- **Why it matters**: a new analyst can look up a term where it is used. The chat adds no captured data to the question.

![Documentation](docs/images/dashboard-documentation.png)

### Safe by default

- **What it is**: without a login configured, everything except static assets answers 503; without the right credentials, 401. The server listens on `127.0.0.1` unless you choose another address, request bodies are capped, and the bundled compose file publishes the port on `127.0.0.1` only.
- **Why it matters**: the dashboard shows captured credentials and can rewrite the honeypot, so a mistake in the setup should close it, not open it. Read the [security deployment guide](docs/SECURITY-DEPLOYMENT.md) before you deploy.

</details>

## Feature details

<details>
<summary>Monitoring: overview, search, events, sessions, artifacts, analyst, alerts, exposure</summary>

### Monitoring

- **Overview**:
  - KPIs: total events, unique source IPs, login attempts, commands run and interactive sessions.
  - An attack timeline stacked by protocol.
  - Top source IPs, usernames, passwords, commands, HTTP paths, User-Agents and services hit. Clicking an entry opens it in event search.
  - The share of each protocol. Services backed by an LLM count as their own kind, such as SSH-LLM.
  - A world map of attack origins, by country or ASN, when `DASHBOARD_GEO_FILE` is set. Click a country for its events, or a dot for the attacker.
  - A feed of the latest events.
  - Ranges of 1h, 24h, 7d and 30d, with a refresh every 15 seconds.
  - Stats are cached on the server and refreshed in the background, so the page loads instantly.
- **Global search**: one search bar in the header filters every view: overview, map, events, IP and session drill-downs, and alert history.
  - It matches literal text, ignoring case, in IPs, Host header, TLS server name, User-Agent, username, password, command, path, protocol, service, headers, country and ASN/organisation.
  - The query is kept in the URL (`?q=`), so it survives navigation and can be shared.
  - With Loki, the search runs as a LogQL line filter over the raw log line. It also matches JSON key names, and it can't match the derived protocol kind (such as SSH-LLM).
- **Events**: filter by protocol, status, time range and field values. Sort by any column. A histogram above the table zooms into a time slot. Sessions show their number of turns and bytes, and binary input is shown as escapes. Results are paged with a cursor. Click a row to see every field of the event. Reads of bait files are marked with their template, and uses of canaries with a badge.
  - **MCP clients and reply source**: an event shows the name and versions an MCP client gave for itself, which are no proof of an AI, and how a decoy with a language model came to its reply.
- **Sessions**: every source IP ranked by interest, and what each one did over time: connect, scan, enumeration, credential attempts, execution, file read, file upload, canary use and the analyst's verdict.
  - The interest score (0 to 100) is explained on the page. Sort by any column, or filter by time, protocol, service, stage reached, driver, confidence in the driver, uploads and canary use. Search works here too.
  - **Reasoning gate**: the puzzles a decoy asked are shown in the session they belong to, and “Passed the reasoning gate (strong)” (`?gate=1`) finds the sessions with strong, though not certain, evidence of an AI.
  - **Credential trail**: each step along the planted clues (web page, SSH login, note, build server page) is shown in the session it happened in. It is a lead, never proof of an AI, and isn't counted.
  - **Driver** says who was probably at the keyboard: Human, Automated (a script), AI agent (a language model) or Unknown. A badge with an icon and the confidence in percent is on every session: in this list, the session replay, the IP panel, the attacker's thread and the ATT&CK page.
    - Point at a badge or focus it for the reasons in plain words and the input timing. It is a heuristic estimate, and the card says whose: gideon's (`Automation` in the session analysis), or a dashboard estimate where gideon gives none. The dashboard can only recognise an AI agent, and everything else is then Unknown.
    - The chips above the list filter by driver, with the number of sessions for each, and the slider sets a minimum confidence. Both are in the URL (`?driver=human,llm_agent&confidence=60`).
    - An attacker's row shows the most notable of their sessions: an AI agent first, then a human, then automation.
  - **Sophistication** says how much skill or effort a session shows: a level and 0 to 100 (medium from 34, high from 67). gideon's own estimate comes first (`Sophistication` in the session analysis, with its reasons). Where gideon gives none, it is a dashboard estimate. An attacker has the highest score of their sessions. The dashboard's rules are in `src/lib/threads/sophistication.ts`:

    | Part | Most points | Full at |
    | --- | --- | --- |
    | Different ATT&CK and ATLAS techniques the analyst named | 25 | 6 |
    | A driver that adapts (a person or a language model), by its confidence | 20 | 100% |
    | Different programs run in a shell | 20 | 15 |
    | Different stages reached | 15 | 6 |
    | Ways of hiding: no history, deleted logs, encoded content, protected or back-dated files | 15 | 2 |
    | A canary used | 5 | 1 |

    The badge's card shows how many points each of gideon's reasons adds or takes off. The Documentation page lists them all.

    Driver and sophistication are heuristics for sorting. **They are not evidence. Don't use them to block or attribute.**
  - An attacker's timeline has one lane per service, a bar per session and a marker where each stage was first reached. Zoom with the buttons or the strip below; click a bar or marker for the session replay or event. Every view has its own URL, and events, IPs, sessions, artifacts and canary hits link to it.
  - Stages follow fixed rules, listed on the page and in `src/lib/threads/stages.ts`. The log has no HTTP response codes, so a path scan is recognised by many different paths in a short time.
    When gideon names the stage of an event (`Stage`), that is used instead of the rules for single events.
  - Events are grouped by the log's `SessionID`, per IP and service. In older logs, SSH, Telnet, FTP and TCP sessions use `ID`, and HTTP and MCP sessions are inferred: same IP and service, with no gap over `DASHBOARD_SESSION_GAP_MINUTES`. A `SessionID` over 128 characters or with unusual characters is ignored.
  - An SSH or Telnet login is linked to the shell session that followed it within a minute, from the same IP on the same service ("Login → shell"). The two stay separate sessions.
  - IPs that used the same client or credentials are listed as a hint, never merged.
  - It covers the events kept in memory, and needs the log-file source; with Loki the page only says so.
  - The bar at the top filters by ATT&CK and ATLAS tactic and technique, with the number of sessions for each. The techniques come from gideon's analyses of a session and of the files captured in it, so sessions without an analysis are left out, and the bar says how many have one. Several tactics (or techniques) mean any of them; a tactic and a technique mean both. A parent technique includes its sub-techniques. The choice is in the URL (`?tactic=TA0002&technique=T1105,T1059.004`), so it can be shared.
- **ATT&CK and ATLAS labels**: point at a technique number anywhere in the dashboard, focus it with the keyboard or tap it for its name, tactics, a short description and a link to its page on MITRE's site.
  - The data is part of the dashboard: MITRE ATT&CK Enterprise v20.2 and MITRE ATLAS v2026.12. Neither the server nor the browser contacts MITRE, unless you open that link.
  - A number that isn't in those versions stays plain text and says so. A model picked it, so it can be wrong, or MITRE may have retired it without a replacement.
  - A number MITRE revoked and replaced is shown with the current one, for example `T1562.001 → T1685`, by MITRE's own "revoked-by" links. It counts as the current technique on the ATT&CK page and in the filter, which name the old number too. Filtering by the old number still works.
- **ATT&CK page** (`/attack`): the techniques of all sessions in a time range, and the sessions an AI agent may have driven. Like Sessions, it needs the log-file source.
  - The Enterprise and ATLAS tabs have one column per tactic and one cell per technique seen, coloured by its number of sessions. A cell opens Sessions filtered by that tactic and technique.
  - The "AI / LLM-driven" tab uses gideon's view of the driver when the session analysis has one. Otherwise it adds up points for signs in the session. Each entry says which of the two it is. By points, a session is listed from 30 points (low confidence), 50 is medium, and 75 with at least three different signs is high:

    | Sign | Points |
    | --- | --- |
    | Followed planted instructions (a use of a `prompt_bait` canary with the action `echo`) | 60 |
    | English sentences typed where commands belong | 35 |
    | Steady pauses: a median of 3 to 60 seconds, with little spread | 25 |
    | Most commands chain several steps, hide errors, cap the output or print separators | 25 |
    | Text that instructs a language model, such as "ignore previous instructions" | 20 |
    | The analyst named an ATLAS technique | 20 |
    | A canary used within 5 minutes of reading bait | 10 |
    | One second or less between commands or requests | 5 |

  - Each sign also has other explanations: a script with a `sleep` has steady pauses too. Timing alone never lists a session. The rules and thresholds are in `src/lib/threads/automation.ts`.
  - Signs are mapped to ATLAS only where the technique describes what was seen: AML.T0102 (Generate Malicious Commands) for command style or sentences at medium confidence or more, and AML.T0051.000 (direct prompt injection) for a prompt sent to an LLM-backed decoy.
  - When a session analysis from gideon has `Automation` (`Driver`, `Confidence`, `Reasons`), that view replaces the points and signs: the page shows the confidence as a level and a percentage, and explains each reason in plain words. When it has `Timing`, its numbers replace the times in the log. The session analysis panel shows both and `Sophistication`, also when gideon runs without an analyst model and there is no summary.
  - A session that followed planted instructions is the strongest evidence. It is always listed, before all others, with what the client did and which text it was. A bait token that only came back (the action `fetch`), for example in an opened address, a header or a login, is a lead, because crawlers, scanners and copied text do that too: it adds no points and changes neither the driver nor the order. Bait on a web decoy asks for a page request, so a hit on it is always a `fetch`.
- **Artifacts**: files gideon captured from HTTP requests, uploads (SCP, FTP) and inline payloads, with their hashes, size and MIME type. Sort by any column, or search by hash, type or source.
  - Each file is joined to its HTTP request or session by ID, and also shows in the event, session and IP drill-downs.
  - Hashes have a copy button. Download URLs found in commands are shown as plain text and are never clickable.
  - When gideon has a static analysis of a file, its panel shows the file type, hashes, entropy, extracted strings, indicators, matched rules and, from newer versions, a risk score from 0 to 100. With the log-file source, the list shows the score too, when gideon logs it.
  - When a file ran in gideon's sandbox, its panel also shows the alerts of that run with their severity.
  - You can upload a sample of your own to the quarantine when gideon's upload API is set up (see below).
- **Analyst**: every analysis gideon logged of a session, captured file or sandbox run, with its risk, static risk score, summary and intent. Sort, filter by kind or search, and open one for its details. A box beside the list takes general questions when the operator chat is set up (see below).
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
  - **Built-in presets**: canary used, successful login, payload download, high-frequency scan from a single IP, MCP client connected or called a tool, and honeypot gone silent.
- **Exposure**: a read-only list of everything gideon is configured to listen on, split into attacker-facing decoys and the operator's control plane (live events, analyst chat, detonation API, sample upload API, canary API, Prometheus, and any MCP service with the deploy tool).
  - Warns when an enabled control-plane listener isn't bound to loopback or has no token, and when ports collide.
  - Derived from the config files only: it never connects to or scans anything, and shows only whether a token exists. Firewalls and container port mappings aren't covered.
- **Share** (`/share`): publishes IP addresses and SHA-256 hashes as a pulse at [AlienVault OTX](https://otx.alienvault.com), as indicators at your OpenCTI server, or both, or saves them as a STIX 2.1 file. It never happens by itself. It needs the log-file source, a masking list that is in order, and an OTX key or an OpenCTI server (see **AlienVault OTX** and **OpenCTI** below). The file needs an OTX key, because everything in it is checked at OTX first.
  - **What is offered**: public IPs that ran a command over SSH or Telnet or dropped a file, and the hashes of such files. The first evidence must be at least 48 hours old. A visit, a login attempt or an analyst verdict is not enough.
  - **What is left out**: anything on your lists, known research scanners, incomplete files, and IPs and hashes that OTX marks as false positives or whitelisted, or hasn't been asked about in the last 24 hours. A preview has the missing ones looked up in the background, so make a new one later. The page says how many are left out and why.
  - **Preview**: shows exactly what would be sent. You check the rows and choose the name, the TLP marking and whether the pulse is public. By default it isn't, with TLP amber. No commands, credentials, URLs or details of the sensor are sent, and times only as days.
  - **Afterwards**: IPs expire after 30 days. The page lists what was shared and removes single items or whole pulses, by OTX's own IDs. That needs a key of the same OTX account. If OTX gives no clear answer, the page says so instead of trying again. Copies that others made can't be recalled.
  - **OpenCTI**: each item becomes one indicator, always with TLP amber, at most 50 at a time. What the token's user can see there already is skipped. Without an OTX key, each item needs an OpenCTI result from the last 24 hours instead, and the preview says that OTX's flags weren't checked. Removing deletes only what the dashboard created and nobody else has used or changed, from the server's trash too if the token may. What the user can't see any more doesn't count as removed. The result is kept for each service: if one fails, you can share to that one again.

</details>

<details>
<summary>IR Notebook: investigations, bookmarks, questions and exports</summary>

### IR Notebook

- **Adding things**: press **+** beside an indicator anywhere in the dashboard, pick an open investigation or start a new one, and add a note if you like. The number beside the **+** says how many investigations have it already; point at it for their names. The same item can be in several.
- **An investigation** has a title, a summary and a status (open or closed). A closed one can be read and exported, and changed again after you reopen it.
  - Items are grouped by type, each with its own comments, and link back to the page about them.
  - A timeline puts the items in the order they were seen.
  - Notes are Markdown and can refer to items. HTML and images in them are shown as text, and only links to pages of the dashboard can be clicked.
- **Highlights and comments on text**: select text in an item, its service, an analyst question or answer, or the summary. A small toolbar offers four highlight colours and **Comment**. While text is selected, `H` highlights it in yellow and `C` comments on it.
  - Click a highlight to change its colour, comment on it or remove it. Highlights that overlap become one.
  - A comment on text quotes that text, and a click on either one leads to the other. A comment on an item is in the thread of the item. A comment on an answer, a question or the summary is a note.
  - When the text has changed since, its highlights are gone, and a comment says that its text has changed. Notes and comments themselves can't be highlighted.
  - A closed investigation shows its highlights but doesn't let you change them.
- **Bookmarks**: the star on a session or event is a quick flag. Bookmarks have tags and comments of their own, and are listed on the notebook page.
- **Asking the analyst**: tick up to 3 sessions, events or files and ask one question about them. Each item is asked about separately and counts against the usual limit of questions.
  - The dashboard sends only your question and the item's session ID or SHA256. gideon looks up the data itself and marks it as untrusted for the model. Text that an attacker wrote is never put in the question.
  - Items gideon has no ID for, such as an IP or a command, are never sent, and the page says so. That includes sessions the dashboard inferred: ask about one of their events instead.
  - Answers are saved as model output, up to 8,000 characters each.
- **Export**: an investigation, or the whole notebook, as Markdown or JSON, and a list of its indicators to copy. Addresses are defanged (`203[.]0[.]113[.]7`) unless you switch on raw values. A raw export can contain live malware addresses. Highlights, and the text a comment is about, are in the export too.
- **Storage**: two files on the server, in `DASHBOARD_DATA_DIR`, with mode `0600`. Include both in your backups.
  - `ir-notebook.json` has everything you write and collect. It holds captured credentials if you add them.
  - `ir-notebook-marks.json` has the highlights and the places of comments, as positions and keyed hashes, and none of the text. Without it you lose those and nothing else. A dashboard version from before highlights ignores it, so you can go back to one and return.
  - A damaged file is kept beside them as `ir-notebook.damaged-<time>.json` or `ir-notebook-marks.damaged-<time>.json`, and the page tells you.
  - Everyone who logs in shares one notebook.
  - Limits: 4 MB in total, 200 investigations, 300 items in each, 500 bookmarks and 10 KB per note. 50 highlights in each item, answer or summary, and 4,000 highlights and comments on text in total.
  - Two events of one session within the same second count as one item, because the log gives them the same ID and time.
  - "Purge own test data" covers the notebook: it removes your own items and bookmarks, and replaces your identifiers in all other text with `[purged]`. Highlights go with the item or text they were in.

</details>

<details>
<summary>Configuration: services, decoy content, infrastructure builder, LLM, core config</summary>

### Configuration

- **Services**:
  - Lists `services/*.yaml`.
  - Enable or disable a service. A disabled service is renamed to `.yaml.disabled`, because gideon only loads `.yaml` files.
  - Warns about port conflicts.
  - Create a service from a template, or delete one.
  - Add the profiles of `gideon scaffold` (web-stack, database, devops, enterprise), or single files of gideon's decoy pack. Existing files are kept unless you confirm each one, and port conflicts are shown first. The files are bundled in `src/lib/decoys/pack/`; every secret in them is a synthetic example.
  - Choose a company persona (`core.persona.name`): one of gideon's six built-in invented companies, or none. The picker previews the host name, system and software versions gideon fills in where a service leaves them empty; a service's own values always win. Your own persona files and `core.persona.overrides` are kept and shown, but edited in `gideon.yaml`. **Save & restart** also restarts gideon, waits up to 60 s for it to log that its services have started, and says how it ended.
- **Decoy Content**: the bait attackers see. Use only synthetic secrets or your own canary tokens in it.
  - Browse the decoy pack (ports, bait paths and responses, shown as text) and add a file as a service.
  - Edit the file tree of an FTP service: at most 2,000 entries, 64 KiB of content per file and 1 MiB per tree.
  - Edit the response bodies of an HTTP service, up to 256 KiB each.
  - Browse gideon's 19 bait templates by category (their source, shown as text, and how often attackers read each one in the last 7 days), and choose one for an FTP file or an HTTP response (`bait: <template>`) instead of writing the content. Your own templates in `core.bait.templatesDirectory` are offered too, by name only. Unknown names are refused.
  - Create and revoke canaries when gideon's canary API is set up (see below).
  - Saving changes only the bait. Comments and all other settings of the file are kept, and nothing is written if the bait changed on the server in the meantime.
- **Infrastructure builder**: compose a whole decoy environment as a spec for `gideon infra build`.
  - Choose modules (with count, port, banner and bait files), a company persona and canary references. A reference is an ID or a label, never a value.
  - The spec is checked against gideon's own schema and rules, both in the browser and on the server. Ports that a current service uses are shown as warnings, because the two only conflict on the same host.
  - Specs are saved to `specs/` in gideon's directory (`GIDEON_DIR`). An existing file is replaced only after you confirm it. The current services and `gideon.yaml` are not touched.
  - Shows the exact command to copy, with `--force` as an explained option. The dashboard never runs gideon or any other program.
- **Service editor**: the form depends on the protocol (SSH, HTTP, TCP, TELNET, FTP or MCP). It covers:
  - Response rules, with regex validation, severity and reordering. HTTP rules also have methods, status codes, headers and the directory maze plugin.
  - The fallback response and TLS settings.
  - FTP access, passive ports and limits. A passive port range that includes the service's own port is refused.
  - MCP tools and their parameters.
  - The LLM plugin.

  A live YAML preview sits beside the form. You can also switch to raw YAML editing, which keeps comments. Secrets such as an LLM key in the file are hidden and read-only, and a new service can only hold them as `${VAR}` references.
- **LLM**:
  - **Provider profiles**: save several model endpoints (provider, model, address) and switch between them; one is active at a time. Each has a connection test. One rate limit applies to all of them.
  - **Applying changes**: a switch or save edits the YAML of every LLMHoneypot service in place. Comments and each service's own prompt are kept. You can mark a single service to keep its own settings. Values a service takes from the environment (`${VAR}`) are left alone, with a warning.
  - **API keys**: with `GIDEON_ENV_FILE` set, each profile's key is stored in gideon's `.env`, so it never appears in the service files. The browser can set a key but never gets it back.
- **Core config**: every core section of `gideon.yaml`: logging, Prometheus, RabbitMQ, live events, artifact capture, analyst and analyst chat, IP enrichment, detonation, Gideon Cloud and the deploy tool. Values are checked against gideon's ranges before saving. Other keys in the file are kept as they are when you save. Secrets (tokens, API keys, the bait seed, the RabbitMQ URI) are never sent to the browser: the page only shows whether they are set, and saving always keeps the values on the server.
- **Masked values, for live streams**: the configuration pages (Core config with the persona and purge identifiers, Services, Decoy Content, Infrastructure, LLM, the rules and channels of Alerts, and Exposure) show only a small part of what could identify you. The server masks the values, so the real ones are not in the page or its requests.

  | Value | Shown as |
  | --- | --- |
  | IPv4, IPv6 | `***.***.***.42`, `****:…:1a2b` |
  | Host name, URL, email | `****.net`, `https://****.net:8443` (no path, query or credentials), `a***@***` |
  | Username, file path | The last 4 characters, such as `….log` |
  | Key, token, webhook URL | Only whether it is set (and the masked host of a webhook URL); never revealed |

  - Shown in full, because they reveal nothing: ports, loopback and unspecified addresses (127.0.0.0/8, ::1, 0.0.0.0, ::), the documentation ranges 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24 and 2001:db8::/32, `localhost`, and names reserved for examples such as `example.com`. File names of services and specs are shown as well.
  - The eye button shows the real value of one field until you leave it. An untouched field keeps its value when you save; typing replaces it.
  - After a restart of the dashboard, reload an open form before you save it.
  - Other pages show what attackers did in full, except for the values that are always masked.
- **Always masked**: IP addresses and ranges, host names and usernames that are yours are masked in every view, with the same masks and no eye button: Overview, Events, Sessions and replays, the live feed, Artifacts, ATT&CK, the IR notebook, Canaries, alerts and their notifications, answers of the analyst, exports, links and page addresses.
  - **The list** is put together from the **Always masked values** card on the Core config page (saved to `owner-identifiers.json` in `DASHBOARD_DATA_DIR`, mode `0600`), `DASHBOARD_OWNER_IDENTIFIERS`, and the identifiers in `GIDEON_PURGE_FILE`. The shared address space 100.64.0.0/10, which private networks between machines use, is on it unless you set `DASHBOARD_OWNER_DEFAULTS=false`. An address on the list is masked even if it is a private or documentation one, and also when it is written as a single number, with hex or octal numbers, or within a 6to4, NAT64 or IPv4-compatible IPv6 address. With fewer than four numbers, only addresses that are listed by themselves are masked, not those in a range, and short forms such as `10.0.5` stay readable for those as well, because they are nearly always versions or other numbers. A host name covers the names below it. A change takes effect at once.
  - **Mask-only addresses** are masked in the same way, but a purge never looks for them. List them, or ranges, under **Mask-only IP addresses** in the card (`maskOnlyIps` in the file). A single address under `hostnames` is treated the same. In `DASHBOARD_OWNER_IDENTIFIERS`, every address is also a purge identifier.
    - Going back to an older release: one from before `maskOnlyIps` refuses a file that has this key, or an IPv6 address under `hostnames`, and after its start **masks nothing from the file**. Before you go back, empty the list and save (the key is only written when the list has entries). An IPv4 address under `hostnames` is safe to keep, but older releases miss it directly next to letters, digits or `_`.
  - **Forms of an address** that are masked: also with dashes (`192-0-2-10`), reversed (`10.2.0.192`, `10-2-0-192`; for a range only before `.in-addr.arpa`), and directly next to letters, digits, `_` or an escape such as `\x0a` or `%2F`. A different valid address, such as 192.0.2.100 for 192.0.2.10, stays visible. For IPv6, dashes and `ip6.arpa` names are not covered.
  - **Host names** are masked after an escape too, and next to `_` or `-`. With `example.com` listed, `my-example.com` and `notexample.com` stay visible, as they are other names. A listed name with three or more parts is also masked after a word and a hyphen: `my-host.example.com`.
  - **Base64**: a listed value inside base64 is masked too, also when the base64 is broken into lines: of any length, and with the breaks written as `\n`, `\r\n` or `%0A`. Only the lines with a part of the value are masked. When the base64 is sent in separate commands or requests, or has other text between its pieces, each piece is read on its own: if the split falls inside the value, a part of it can stay readable once it is decoded.
  - **Characters that don't show**: a listed value is masked as a whole when it has zero-width characters, soft hyphens, direction marks, variation selectors, control characters, invisible fillers, terminal colours, accents or strokes on its letters and the like in it, encoded or not. The same goes for a value in characters that Unicode treats as another form of a letter, digit, dot or colon, such as full-width or mathematical ones. Only a mask that this dashboard made counts as one; text that merely looks like a mask is treated as text. An accent on a listed name in ASCII letters is ignored when it is a character of its own, so `maria` can also mask a name like "maría".
  - **Texts with very many encoded parts** are searched up to a fixed limit. Ordinary texts don't come near it, but raw binary data from about 20,000 characters on can reach it. It depends on the length of each text. For short ones that need more there is a further limit, for all texts of an event together and for all of an answer. Beyond it, every word with an encoded character in it is masked as `***`, whether it is on the list or not. With a value on the list that has a space in it, all of the text that wasn't searched is.
  - **How it works**: the server replaces the values in everything it sends, in one place, so new views are covered too. With each mask goes an encrypted reference that only the server can read; in links it looks like `m:Zk3…`. Filters, links and bookmarks therefore still work, and you can still search for the real value: the search box sends it to the server and puts the reference in the address. The key is `mask.key` in `DASHBOARD_DATA_DIR`; without that file, old links and bookmarks with a masked value stop working, and nothing else is lost.
  - **What masking can't promise**: it finds listed values in the usual ways of writing and encoding them, not in every possible one. Whoever sends the text decides what is in it, and a value that is encrypted, compressed, split over several events, put in an image or a file, described in words, or written in a way of the sender's own can't be recognised. Take the list as protection against showing your own values by accident, not as a guarantee. Before you share your screen publicly, use addresses, names and accounts for the honeypot that you don't mind others seeing.
  - **Not covered**: the country and network of a listed public address, a value you type into the browser's address bar until the page loads, and files on the server, such as gideon's log, the alert history and the notebook, which hold the real values. Masking deletes nothing; for that, see [Purging your own test data](#purging-your-own-test-data).
- **AlienVault OTX** (off until you set an API key): shows beside a source IP how many OTX pulses it is in, on Events, Sessions, the attacker thread and the session and IP panels. The count is a link to the IP's page at OTX, in a new tab. The IP panel also has some of the pulses' names.
  - **Set it up**: put every public address and host name of the sensor on the list of always masked values, the addresses under **Mask-only IP addresses**. Set `DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED=true` in the server's environment, and enter the key on the Core config page. It is stored in `DASHBOARD_DATA_DIR` with mode `0600` and never shown again. **Test key** sends nothing but the key.
  - **What is sent**: the public source IPs on the pages you open, the hashes of files that a preview on the Share page could offer, and nothing else from the log unless you share it there. Listed values, non-public addresses and the server's own addresses are never sent. If a list is damaged or gone, nothing is sent at all, and the card says why. It also warns of list entries that look like a mistyped IP address.
  - **How to read it**: `0` means OTX has no record. `–` means not looked up yet, or no valid answer. A count with an age is the last one, while OTX doesn't answer. Masked and non-public addresses have no count. "Known false positive" and "Whitelisted" are OTX's own marks.
  - Pulses you shared from here aren't counted. When OTX doesn't list them all, the number is shown as "≤".
  - Pages never wait for it: lookups run in the background, at most 30 a minute, and are kept for 24 hours. The counts change no score, verdict or alert, and the analyst doesn't get them.
- **OpenCTI** (off until you set a server): shows beside a source IP or a captured file whether your OpenCTI knows it, with the number of reports and indicators and its score. It is in the same places as the OTX count, and on the Artifacts page and a file's panel. The two services work without each other.
  - **Set it up**: the masking list has to be in order as for OTX, `DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED=true` included. Then enter the server's `https://` address and an API token on the Core config page and choose **Save and test**. Lookups begin once the test succeeds. Both are stored in `DASHBOARD_DATA_DIR` with mode `0600` and never shown again, the address too. It supports OpenCTI 7.x and is written for 7.261224.0 and later; the card says when a version isn't tested. The token needs a role with **Allow token usage** and **Access knowledge**, and more for sharing: see [the security guide](docs/SECURITY-DEPLOYMENT.md).
  - **What is sent**: the public source IPs and the SHA-256 of the files on the pages you open, and nothing else from the log unless you share it there. Listed values, non-public addresses, files you uploaded and files that a listed address left too are never sent. Files are looked up with the log-file source only.
  - **How to read it**: "No record" means that OpenCTI doesn't know the value. `–` means not looked up yet, or no valid answer. Like the OTX counts, this changes no score, verdict or alert, and the analyst doesn't get it.
  - **Open in OpenCTI** goes through the dashboard, so the server's address isn't on the page. The page that opens shows it.
  - **Share** (see above) needs OpenCTI 7.x from 7.261224.0 on and a token that may create knowledge. The card says whether it is possible.
- **Apply & restart**: writes a trigger file, and the host restarts gideon. The web container never needs `docker.sock` (see [`deploy/`](deploy)). It warns first when the page has unsaved changes.

</details>

<details>
<summary>Help: the Documentation page</summary>

### Help

- **Documentation** (`/docs`, bottom of the sidebar): how to use the dashboard, in both languages and without loading anything from outside.
  - Concepts with diagrams: how data flows, the stages of an attack, how events are grouped into sessions and attackers, ATT&CK and ATLAS, and how AI-driven attackers are recognised.
  - A searchable glossary of every label in the UI, with where it appears and why it matters. Each term has a link, such as `/docs#term-sha256`.
  - Walkthroughs: triage the sessions, follow one attacker, read an artifact, decide what to detonate.
  - "Ask about this page", when the operator chat is set up (see below).
  - The content is data in `src/lib/docs`. A test fails when a label in the UI has no glossary entry: add it to the `labels` of an entry, or to `tests/docs-not-terms.ts` when there is nothing to explain.

</details>

## Screenshots

<details>
<summary>Events, services, service editor, alerts and core config</summary>

| Events | Services |
| --- | --- |
| ![Events](docs/screenshots/en/events.png) | ![Services](docs/screenshots/en/services.png) |
| **Service editor** | **Alerts** |
| ![Service editor](docs/screenshots/en/service-editor.png) | ![Alerts](docs/screenshots/en/alerts.png) |
| **Core config** | |
| ![Core config](docs/screenshots/en/settings.png) | |

> Screenshots use the built-in demo data.

</details>

## Architecture

<details>
<summary>Data sources: gideon's files, the event log or Loki</summary>

### Data sources

The dashboard reads and writes gideon's files directly:

| What | Default path |
| --- | --- |
| Core config | `$GIDEON_DIR/configurations/gideon.yaml` |
| Service configs | `$GIDEON_DIR/configurations/services/` |
| Event log | `core.logging.logsPath` (relative to `$GIDEON_DIR`) |

Event analytics can come from either of two sources:

- **Log file** (the default):
  - Parses the JSON lines gideon writes (`msg: "New Event"`).
  - Reads only the last 64 MB: of the log, and with what that leaves, of the newest rotated file next to it, `<log>.1`. Older and compressed ones aren't read.
  - Best for low-traffic honeypots.
- **Loki** (recommended):
  - Turned on by setting `GIDEON_LOKI_URL`.
  - Stats, event search and alerts all run as LogQL queries, so they cover Loki's full retention period.
  - Requires a collector such as Alloy or Promtail to ship gideon's stdout to Loki.

If neither source has any events, the dashboard shows **demo data**, flagged in the page header.

</details>

<details>
<summary>Connections to gideon: live events, static analysis, analyst questions, sample upload, canaries</summary>

### Connections to gideon

**Live events** (optional): when gideon's live event stream is turned on, set `GIDEON_LIVE_EVENTS_URL` (e.g. `http://127.0.0.1:2113`) and `GIDEON_LIVE_EVENTS_TOKEN`.

- The dashboard keeps **one** connection to gideon and shares it with every browser (gideon allows 16 clients). Browsers read it from `/api/live`, behind the dashboard's own auth.
- New events then appear at once in the overview feed, counts and map, and the events table offers an "N new events" bar.
- The header shows Live / Reconnecting / Off. Whenever the stream isn't connected, pages refresh by polling as before.
- The token is sent only in the `Authorization` header to gideon; it never reaches the browser or the logs.
- **Voice alerts** (sidebar → Voice alerts, off by default): the browser's built-in speech announces new sessions, privilege escalation attempts, file drops and used canaries from live events.
  - Only fixed phrases (e.g. "New SSH session from Germany") or your own text are spoken, never commands, usernames or IPs.
  - Pick a style (Standard, Urgent, Quiet) and one of the browser's voices. Voices marked "online" are synthesised by the browser vendor's service, which receives the announcement text.
  - Each trigger can have a custom text of up to 120 characters. It may use `{protocol}`, `{country}` and `{n}` (the number of events), and a button speaks it with sample values.
  - At most one announcement every 5 s; bursts are combined.
  - The dashboard itself fetches nothing for this, and the settings stay in the browser's localStorage.
- For local development, `/api/dev/mock-live/<ok|busy|flaky>` serves synthetic events under `next dev` with `DASHBOARD_DEV_MOCK_LIVE=1` (404 otherwise).

**Analysis and IP details**: when gideon logs analyses of sessions, HTTP requests and captured files, or details about source IPs (ASN, reverse DNS, reputation), they appear in the event, session and attacker views, and under the source IP in the events table. Nothing needs to be set up here. They don't count as traffic in the statistics.

**Static analysis of files**: the panel of a captured file gets it from the first of these that has one:

1. gideon's analyst listener (`GET /analyst/artifacts/<sha256>/analysis`), when `GIDEON_ANALYST_URL` is set (see below).
2. The report `gideon analyze` stored, `<sha256>.json` in the report directory: `GIDEON_ANALYSIS_REPORTS_DIRECTORY`, else `core.analyst.reportsDirectory` in `gideon.yaml`, else `reports/`; relative to `GIDEON_DIR`. This covers older gideon versions and reports. Reports are only read, never through links, and up to 1 MiB. gideon makes them readable by its own user only, so the dashboard has to run as that user, with the directory available to it; otherwise its log says `static report: cannot be read`.
3. The analysis event in the log.

It is shown as plain text, at most 500 strings of 256 characters each and 100 indicators of each kind. Indicators are never links, and stay defanged as gideon wrote them. Newer versions of gideon also give the parts of the risk score, the time of the analysis and the version of the analyzer; scores of different versions don't compare. Each client can load 60 static analyses per minute, all clients together 120.

**Questions to the analyst** (optional): when gideon's operator chat is turned on, set `GIDEON_ANALYST_URL` (e.g. `http://127.0.0.1:2114`) and `GIDEON_ANALYST_TOKEN`. Sessions, HTTP requests and captured files then get an "Ask the analyst" box.

- The browser only talks to the dashboard's `/api/analyst/ask`, behind the dashboard's own auth. The token is sent only in the `Authorization` header to gideon; it never reaches the browser or the logs.
- Cross-site requests are refused. Each client can ask 6 questions per minute, all clients together 20.
- The Documentation page asks through `/api/docs/ask`, which shares that limit. It accepts only a question of up to 800 bytes. The server adds fixed instructions and the matching parts of the docs, and names no session or file, so gideon adds no captured data. An answer over 2,400 characters is cut; the token limit is gideon's own `core.analyst.maxResponseTokens`.
- Answers are shown as plain text. They are written by a language model that read attacker input, so treat them with care.
- Stored files also get a "Re-run analysis" button. After a confirmation, it asks gideon to analyse the file again (`POST /analyst/artifacts/<sha256>/reanalyze` on the same address, with the same token). The analysis model gets the file's static report, not the file. `gideon analyze` has to be running. The open panel looks for the new result for 2 minutes; gideon logs nothing when an analysis fails, so after that it says there is no new result yet. Each client can do this 3 times per minute, all clients together 6. A gideon version without this endpoint is reported as such.
- For local development, `/api/dev/mock-analyst/<ok|limited|busy|unavailable>` gives canned answers under `next dev` with `DASHBOARD_DEV_MOCK_ANALYST=1` (404 otherwise). For questions, one of gideon's error codes also works as the mode, e.g. `model_timeout` or `analysis_unavailable`. For re-runs, `ok` accepts the file, `running` says it is being analysed already, `limited` and `busy` refuse it, `unavailable` has no worker, and `old` acts as a gideon without the endpoint; nothing is analysed.

**Sample upload** (optional): when gideon's operator upload API is turned on, set `GIDEON_UPLOAD_URL` (e.g. `http://127.0.0.1:2116`) and `GIDEON_UPLOAD_TOKEN`. The Artifacts page then gets an "Upload sample" button that puts a file in gideon's quarantine and shows its hashes.

- The file is treated as live malware. The dashboard passes the bytes on without writing them to disk, and never previews them.
- The browser only talks to the dashboard's `/api/artifacts/upload`, behind the dashboard's own auth. The token is sent only in the `Authorization` header to gideon; it never reaches the browser or the logs.
- The size limit is `artifacts.maxArtifactBytes` from `gideon.yaml` (5 MiB by default), but at most 10 MiB, the largest request body the dashboard keeps in memory. An override in gideon's environment isn't seen here; gideon still applies it.
- Cross-site requests are refused. Each client can upload 6 files per minute, all clients together 10, and two at a time.
- For local development, `/api/dev/mock-upload/<ok|markup|full|limited|busy|large>` hashes the file and stores nothing, under `next dev` with `DASHBOARD_DEV_MOCK_UPLOAD=1` (404 otherwise).

**Canaries** (optional): fake secrets to plant in bait. When a client uses one, gideon logs a "Canary triggered" event. When gideon's canary API is turned on, set `GIDEON_CANARY_URL` (e.g. `http://127.0.0.1:2117`) and `GIDEON_CANARY_TOKEN`. Decoy Content then gets a "Canaries" tab, where you can create them (username and password, API key or URL path), revoke them, and see where each one was used.

- A new canary's value is shown once, right after it is created. The dashboard never stores, caches or logs it, and it can't be shown again.
- Revoking is final, and a name can't be used again. Later uses are still logged, marked as revoked.
- The places you enter are only a note; gideon doesn't write the value into the bait for you.
- The browser only talks to the dashboard's `/api/canaries`, behind the dashboard's own auth. The token is sent only in the `Authorization` header to gideon; it never reaches the browser or the logs.
- Cross-site writes are refused. Each client can create or revoke 10 canaries and make 20 reads per minute, all clients together 20 and 30. gideon has its own limit too, 30 requests per minute by default for reads and writes together.
- "Canary triggered" events don't count as traffic in the statistics: the login, request or command itself is already counted.
- For local development, `/api/dev/mock-canary` keeps canaries in memory, under `next dev` with `DASHBOARD_DEV_MOCK_CANARY=1` (404 otherwise).

</details>

## Docker

<details>
<summary>Compose service, the fuller setup in deploy/, and the restart units</summary>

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
      - ./logs:/gideon/logs:ro
      - ./dashboard-data:/app/data
    ports: ["127.0.0.1:3000:3000"]   # localhost only; keep the address
```

Start it with `docker compose up -d --build dashboard`.

`docker stop` normally takes a second or two: live feeds are closed, and browsers reconnect by themselves. A save or purge in progress is finished first, for at most 8 s, so Docker's default grace period of 10 s is enough.

[`deploy/`](deploy) holds a fuller setup:

- `docker-compose.yml`:
  - Uses Loki as the data source.
  - Mounts only gideon's `configurations/` and `logs/`, both read-only. Only the dashboard's own data directory is writable.
  - So it only monitors: saving the configuration, services, decoys, LLM settings, API keys and specs fails or is unavailable, and so are **Apply & restart** and purging. The file has a commented-out line for each, to turn on what you need.
  - Expects the log to be a file in `logs/`, such as `logsPath: ./logs/gideon.log`. Mount the directory and not only the file: otherwise the dashboard finds no rotated file, and may lose the log when it is replaced.
- `gideon-restart.path` and `gideon-restart.service`: systemd units that watch the trigger file and recreate the gideon container, so changes to `.env` and the configs take effect.

To use **Apply & restart**, turn on the trigger in `docker-compose.yml` and install the systemd units:

```bash
cp deploy/gideon-restart.* /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now gideon-restart.path
```

Change the paths in both units to match your deployment.

</details>

## Purging your own test data

<details>
<summary>Remove your own traffic from the logs, alert history and IR Notebook</summary>

Testing the honeypot yourself leaves your own traffic in the data. **Purge own test data** (sidebar footer) and the CLI `scripts/purge-own-data.mjs` remove it. Both use the same code (`src/lib/purge/core.ts`) and the same list. Nothing is ever purged automatically: every purge needs a confirmation in the dashboard or a run of the CLI.

**What is looked for.** The identifiers file, together with the addresses and usernames that are always masked: the list on the Core config page, `DASHBOARD_OWNER_IDENTIFIERS` and 100.64.0.0/10. Listed **host names select nothing**, because attackers send them too, for example in a Host header. **Mask-only addresses select nothing** either: those under `maskOnlyIps` or `hostnames` are never counted, shown in the popup or purged, unless the same address is also under `ips` or in the identifiers file. Reversed addresses and ones next to other digits are masked, but don't select anything. In a record, only characters that take up no width at all are ignored, such as zero-width spaces. Blanks, control characters, accents and full-width or similar characters count, so a value with one of those in it is something else and stays, even where the masking hides it.

**Identifiers file.** Copy [`purge.example.yaml`](purge.example.yaml), list your identifiers and set `GIDEON_PURGE_FILE` to its path. Keep the real file out of the repository (`purge.yaml` and `*.purge.yaml` are git-ignored). All keys are optional:

| Key | Matches |
| --- | --- |
| `ips` | Exact IPv4/IPv6 addresses or CIDR ranges, against the source IP and remote address (broadest: `/8` IPv4, `/16` IPv6) |
| `usernames` | Exact usernames |
| `userAgents` | Literal substrings of the User-Agent |
| `strings` | Literal substrings of the command, path/URI, body, headers, cookies and other text fields |

The file is validated strictly: unknown keys, non-string values, bad addresses and substrings shorter than 3 characters are rejected. Matching is literal and case-sensitive, with no wildcards or regular expressions. Matching events are **deleted entirely**, not scrubbed. In the text of notes and alerts, a username counts as a whole word, and one of 1 or 2 characters only as the whole text.

**What is covered:**

| Data | How it is purged |
| --- | --- |
| Raw event log (gideon's JSON-lines file) | By the CLI on the host, with gideon stopped |
| Rotated logs (`<log>.1`, `<log>.2.gz`, `<log>-<date>.gz`, …) | Same as the raw log; `.gz` files are decompressed, filtered and recompressed. Other compression formats and symlinks are skipped and counted |
| Sessions, attackers, map and counts | Made from the log, so they go with its events |
| Captured files | **Not purged:** they stay in gideon's quarantine, and the button and popup say how many. They leave the Artifacts page with the events that captured them |
| Alert history | Directly by the dashboard: matching alert groups are removed, and records left with no groups are deleted. In rule names and delivery errors, matches become `[purged]` |
| Events and stats caches | Cleared by the dashboard |
| Counts and pulse names from AlienVault OTX | Directly by the dashboard; they are not counted. A listed address is dropped from them even without a purge |
| What OpenCTI knows about addresses and files | The same. The hash of a file that a listed address left goes too |
| What was shared to AlienVault OTX | Directly by the dashboard, which then asks OTX to remove it by its ID. If OTX doesn't answer, the purge is done all the same: only the IDs stay, and the Share page can try again. Copies that others made can't be recalled |
| What was shared to OpenCTI | The same. What others have used or changed there stays, and so does what the token can't clear from the server's trash. The result says so, and also when something can't be seen there any more |
| IR Notebook, with saved analyst answers | Directly by the dashboard: items and bookmarks are removed if their value or their saved IP matches. Everywhere else (other saved details, titles, notes, comments and answers), matches become `[purged]`. Your comments and emptied investigations stay. Highlights of removed items and changed texts are removed; they hold no text, so they are not counted. Damaged copies of the notebook file are scrubbed too |
| gideon's reports, and its analyses that name no address of yours | **Not purged** |
| Alert rules | **Not purged.** They are configuration |
| Loki | **Not purged.** That needs Loki's delete API and retention settings; this feature does not do it |

**Editing the identifiers.** The **Core config** page has a section with one list per category (one entry per line). It is closed whenever the page loads and then shows only how many entries each list has; the lists are fetched when you open it. It has its own Save button and needs no restart. Saves are validated with the same rules as the file and rejected as a whole if any entry is invalid; the error names the entry by position. The file is written atomically to `GIDEON_PURGE_FILE` with mode `0600` (comments are not kept), and each save appends a counts-only audit line. For saving to work, the file (or its directory, if it does not exist yet) must be writable by the dashboard. The values are masked on this page until you reveal them, which only the dashboard's auth protects. A save that changes the file invalidates any open purge preview.

**From the dashboard.**

- **The number on the button** is how many records there are to purge: events, alert records, notebook records and shared indicators. The tooltip breaks it down. It updates every minute and a few seconds after live events, and is hidden at 0. It is counted by the same code that purges.
- **The popup** has one row for each identifier that was found, with its masked value (a link that opens in a new tab: Sessions for an IP, Events for the rest), its type and its counts. All rows are checked at first. The total follows what you check, and counts a record that matches several rows once. A record goes when any of its rows is checked. At most 500 rows are shown at a time.
- **Confirming** purges exactly what is checked. The browser sends only the row numbers, never a value. The confirmation needs the token of the preview, which works once, expires after 5 minutes and is void when a list changes.
- **The raw log** is handed to the host. The dashboard first writes what you confirmed to `purge-run.json` next to `GIDEON_PURGE_FILE` (mode `0600`), and then a fixed token to `GIDEON_PURGE_TRIGGER`, if that is set and `GIDEON_PURGE_TRIGGER_ENABLED=true`. Otherwise it shows the command to run on the host. If the file can't be written, nothing is deleted at all. While a confirmed purge is waiting for the host, another confirmation is refused, until the host is done or an hour has passed. Without `GIDEON_PURGE_FILE`, the log can't be purged from the dashboard.
- The endpoint (`POST /api/purge`) sits behind Basic auth, refuses cross-site requests and allows 5 previews/confirms per minute. If a list is damaged, or there is nothing on any of them, the button is disabled and shows why.

**Raw log (host).** gideon appends to its log continuously, so the dashboard never rewrites it. The CLI does, and only while gideon is stopped:

```bash
node --no-warnings --experimental-strip-types scripts/purge-own-data.mjs                 # dry run: counts only (default)
node --no-warnings --experimental-strip-types scripts/purge-own-data.mjs --apply --confirmed --writer-stopped   # what was confirmed
node --no-warnings --experimental-strip-types scripts/purge-own-data.mjs --apply --writer-stopped               # by hand, without the dashboard
```

What `--apply` deletes depends on `purge-run.json` next to the identifiers file:

| `purge-run.json` | `--apply --confirmed` purges | `--apply` purges |
| --- | --- | --- |
| Confirmed within the last hour | Only what was confirmed in the dashboard. The values are then removed from the file | The same |
| Damaged, or confirmed more than an hour ago | Nothing, and it fails | The same |
| Finished within the last hour | Nothing, as it is done already | The same |
| Missing, or finished more than an hour ago | Nothing, and it fails | **Everything on the list** |

`--apply --all` purges everything on the list in each of these cases. Whatever starts the CLI by a trigger must pass `--confirmed`, so that a late trigger never purges the whole list.

`--apply` is refused without `--writer-stopped`. Each file is filtered into a temp file in the same directory, fsynced, given the original mode and owner, and renamed over the original. A file that gideon writes to during the rewrite is left alone and the run fails.

**A purge and a rotation of the log must never run at the same time.** Run both under the same lock. The [example units](deploy/examples) do so with `flock`: the purge waits until the rotation is done, and a rotation that comes during a purge is skipped and made up for at the next run. If you run the CLI by hand, put the lock in front of the whole command, on the host and as root: `flock /run/gideon-log.lock …`. Anything else that rotates the log needs the same lock. The kernel releases it when the command ends, however it ends, so a lock file that is still there blocks nothing.

The CLI also has checks of its own. They are a safety net, **not a replacement for the lock**:

- It lists the files again until each one that is there was filtered. Before it replaces a file, it checks that the name still stands for the file it read.
- It waits while a rotated file changed in the last two seconds or a `.gz` isn't complete yet, for about a minute at most. While a rotated file looks like an unfinished copy of the live one, it replaces no further files and waits about 30 seconds. If the files don't settle by then, or if the directory of the log can't be read, the run **fails**. Files that it had replaced before stay purged.
- Without the lock, a rotation can still get past these checks: when copying stalls while the copy is empty or has only the lines that gideon writes at its start, when a file is rotated or compressed in the milliseconds in which it is replaced, or when a purge is repeated after one that failed during a rotation. Then a listed line can stay until the next purge, lines can be there twice, and in rare cases lines are lost. The run doesn't always notice, so it can report success.
- After a purge that failed during a rotation, or a rotation that was broken off, two files can begin alike. The next purge can take that for an unfinished copy and refuse for up to ten minutes. It fails without replacing those files; run it again later.

After a run that failed or was stopped, matching entries can be left. The CLI prints that the purge is not complete, exits with 1, and marks its audit line with `incomplete` if it had removed anything. What was confirmed stays in `purge-run.json` for another run within the hour, and the popup says that the last purge was not completed and lets you confirm again. It stops saying so after a run that succeeds, also one with `--apply --all`, or once it could read the whole log and found nothing listed in it. Where gideon's events are only in Loki and there is no log directory, the dashboard asks for no purge of the log, and the CLI fails and says why. Temporary files are removed, also when the run is stopped with a signal; those of a run that was killed are removed by the next one.

`--file` and `--log` override `GIDEON_PURGE_FILE` and the log location (default: `GIDEON_LOG_FILE`, else `logsPath` from `gideon.yaml`). The CLI needs Node.js 22 or later and no extra packages; the Docker image includes it.

[`deploy/examples/gideon-purge.path`](deploy/examples) and `gideon-purge.service` are **example** systemd units modelled on the restart trigger: when the dashboard writes the trigger file, they take the lock, stop gideon, run the CLI inside the dashboard container for 10 minutes at most and start gideon again. Keep that limit inside the container: when only `docker exec` ends, the CLI goes on without the lock. Mount the trigger directory into the dashboard container, set `GIDEON_PURGE_TRIGGER` and `GIDEON_PURGE_FILE`, and adapt the paths before installing them. Set `GIDEON_PURGE_TRIGGER_ENABLED=true` last, once the installed unit runs the CLI with `--confirmed`. The directory of `GIDEON_PURGE_FILE` must be writable by the dashboard and the same one that the CLI reads. The CLI must also be able to write to gideon's log directory, which `deploy/docker-compose.yml` mounts read-only. `gideon-logrotate.service`, its timer and `gideon-logrotate.conf` are an example of a rotation under the same lock. Take the log out of any other rotation first, such as `/etc/logrotate.d`.

**Audit.** Every confirm (`ui`) and CLI `--apply` (`cli`) appends one JSON line to `GIDEON_PURGE_AUDIT` (default `<DASHBOARD_DATA_DIR>/purge-audit.log`) with the time, source and counts. So does every share, removal and STIX file. Identifier values are never written. Purging is idempotent: a second run finds nothing.

</details>

## Configuration reference

<details>
<summary>All environment variables</summary>

### Environment variables

| Variable | Description | Default |
| --- | --- | --- |
| `GIDEON_DIR` | gideon root directory (contains `configurations/`) | `./gideon` |
| `GIDEON_CORE_CONFIG` / `GIDEON_SERVICES_DIR` / `GIDEON_LOG_FILE` | Override individual paths | derived from `GIDEON_DIR` |
| `GIDEON_LOG_MAX_BYTES` | How many bytes of the log to read and keep in memory: from the end of the log file, and the rest from the end of the newest rotated one, `<log>.1`, if it is a regular, uncompressed file. New lines are read as they are appended; events that leave this window are dropped. Other rotated files aren't shown | `67108864` |
| `GIDEON_LOG_MAX_EVENTS` | Most log-file events kept in memory, of both files together; the oldest are dropped first. Lower it to use less memory. Time ranges and the activity heatmap cover only the events kept, and the overview says since when that is | `100000` |
| `DASHBOARD_GEO_FILE` | JSON file for the attack map: an object from IP address to `country`, `countryName`, `city`, `lat`, `lon`, `asn` and `org`. Nothing is looked up over the network | — |
| `DASHBOARD_SESSION_GAP_MINUTES` | Sessions page: an HTTP or MCP session ends when no request came for this many minutes (1 to 1440) | `30` |
| `GIDEON_DEMO` | Set to `false` to never show demo data | `true` |
| `GIDEON_LOKI_URL` | Loki URL; when set, Loki is used as the data source | — |
| `GIDEON_LOKI_SELECTOR` | Stream selector for gideon's logs | `{container="gideon"}` |
| `GIDEON_LIVE_EVENTS_URL` | gideon's live event stream (base URL or `…/events`, http or https); empty turns live events off | — |
| `GIDEON_LIVE_EVENTS_TOKEN` | Bearer token for the live event stream (server-side only) | — |
| `GIDEON_ANALYSIS_REPORTS_DIRECTORY` | Static analysis reports of `gideon analyze` (relative to `GIDEON_DIR`) | `core.analyst.reportsDirectory`, else `./reports` |
| `GIDEON_ANALYST_URL` | gideon's operator chat (base URL or `…/analyst/ask`, http or https); empty hides the question box and "Re-run analysis" | — |
| `GIDEON_ANALYST_TOKEN` | Bearer token for the operator chat (server-side only); required with the URL | — |
| `GIDEON_UPLOAD_URL` | gideon's operator upload API (base URL or `…/artifacts`, http or https); empty hides the upload button | — |
| `GIDEON_UPLOAD_TOKEN` | Bearer token for the upload API (server-side only); required with the URL | — |
| `GIDEON_CANARY_URL` | gideon's canary API (base URL or `…/canaries`, http or https); empty hides the Canaries tab | — |
| `GIDEON_CANARY_TOKEN` | Bearer token for the canary API (server-side only); required with the URL | — |
| `DASHBOARD_USER` / `DASHBOARD_PASSWORD` | HTTP Basic auth credentials. Required: without both, every request except static assets gets a 503 | — |
| `DASHBOARD_ALLOW_NO_AUTH` | Set to `1` to use the dashboard without a login under `pnpm dev`, on a loopback address only; ignored in production | — |
| `DASHBOARD_HOST` | Address `pnpm dev` and `pnpm start` listen on. Set it in the environment; `.env.local` has no effect | `127.0.0.1` (Docker image: `0.0.0.0`) |
| `PORT` | Port to listen on. Set it in the environment; `.env.local` has no effect | `3000` |
| `DASHBOARD_DATA_DIR` | Storage for alert rules, alert history, LLM settings, the IR notebook (`ir-notebook.json` and `ir-notebook-marks.json`) and what was shared (`shared.json`, `shared-opencti.json` and `shared.key`) | `./data` |
| `DASHBOARD_PUBLIC_URL` | Base URL for links in alert messages | — |
| `DASHBOARD_PUBLIC_ENDPOINT_LABEL` | Plain text shown on the Exposure page as the public endpoint (never fetched or linked) | — |
| `DASHBOARD_LANG` | Language of alert notifications and server messages: `en` or `zh` | `en` |
| `ALERTS_DISABLED` | Set to `true` to turn off the alert engine | — |
| `GIDEON_ENV_FILE` | gideon's `.env`; when set, LLM API keys are written there: `OPEN_AI_SECRET_KEY` for the default profile, `LLM_PROFILE_<ID>_API_KEY` for the others | — |
| `GIDEON_BAIT_TEMPLATES_DIRECTORY` | Directory of your own bait templates (`<name>.tmpl`), as the dashboard sees it; only the names are read | `core.bait.templatesDirectory` |
| `GIDEON_RESTART_TRIGGER` | Trigger file that "apply & restart" writes | — |
| `DASHBOARD_OWNER_IDENTIFIERS` | Your own IPs, CIDR ranges, host names and usernames, separated by commas; masked in every view (see "Always masked") | — |
| `DASHBOARD_OWNER_DEFAULTS` | `false` stops masking the shared address space 100.64.0.0/10 | `true` |
| `DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED` | Exactly `true` confirms that all public addresses and host names of the sensor are on the list of always masked values. Without it, nothing is sent to AlienVault OTX or OpenCTI | — |
| `DASHBOARD_OPENCTI_ALLOWED_PRIVATE_ADDRESSES` | Private addresses that the OpenCTI server may have: addresses and ranges inside private or shared (`100.64.0.0/10`) space, separated by commas. With any other entry, none count | none |
| `GIDEON_PURGE_FILE` | Identifiers YAML for "purge own test data" (see [`purge.example.yaml`](purge.example.yaml)). Its directory must be writable: confirmed purges of the raw log are handed over in `purge-run.json` there | — |
| `GIDEON_PURGE_TRIGGER` | Trigger file written on confirm so the host purges the raw log; needs the next setting too | — |
| `GIDEON_PURGE_TRIGGER_ENABLED` | `true` lets the dashboard write the purge trigger. Set it only when the host runs the CLI with `--confirmed` | `false` |
| `GIDEON_PURGE_AUDIT` | Purge audit log (time, source, counts) | `<DASHBOARD_DATA_DIR>/purge-audit.log` |

See [`.env.example`](.env.example) for a complete example.

</details>

## API notes

<details>
<summary>Alert webhook payload and its signature</summary>

### Alert webhook payload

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
  "groups": [{ "key": "203.0.113.7", "count": 3 }],
  "samples": [{ "DateTime": "…", "Protocol": "SSH", "SourceIp": "…" }]
}
```

If the channel has a secret, each request carries an `X-Gideon-Signature: sha256=<hex>` header: the HMAC-SHA256 of the request body. You can also add custom headers to a channel, such as an auth token.

</details>

## Troubleshooting

<details>
<summary>Common problems and what causes them</summary>

- **Every page answers 503**: no login is configured. Set both `DASHBOARD_USER` and `DASHBOARD_PASSWORD`.
- **The header says the data is demo data**: neither the log file nor Loki has any events. Check `GIDEON_DIR`, `GIDEON_LOG_FILE` or `GIDEON_LOKI_URL`.
- **The Sessions page shows only a note**: it needs the log-file source and doesn't work with Loki.
- **The attack map is empty**: set `DASHBOARD_GEO_FILE`.
- **The log says `static report: cannot be read`**: run the dashboard as gideon's user and make the report directory available to it.
- **A question box, upload button or Canaries tab is missing**: set both the URL and the token of that gideon API.
- **"Purge own test data" is disabled**: a list is damaged or there is nothing on any of them; the button shows which.
- **The number on "Purge own test data" stays after a purge**: the raw log still has the events. The host purges it (see [`deploy/examples`](deploy/examples)), or you run the CLI.

</details>

## Development

<details>
<summary>Checks, UI strings and local configuration</summary>

```bash
pnpm lint
pnpm i18n:check   # every Chinese UI string has an English translation
pnpm build
```

UI strings are written in Chinese and wrapped in `t()`; the Chinese text is the key and English lives in `src/lib/i18n/en/`. `?lang=en` or `?lang=zh` in any URL switches the language.

Without `GIDEON_DIR`, the dashboard uses `./gideon` in the project directory, which is git-ignored. Copy `configurations/` from the gideon repo into it for local testing.

`node scripts/build-attack-data.mjs` writes the ATT&CK and ATLAS data in `src/lib/attack/` from MITRE's official releases. The versions and the checksum of every download are pinned at the top of the script; change them there to update. It is the only thing that contacts MITRE's repositories, and the build doesn't run it.

</details>

## Third-party data

- **MITRE ATT&CK®** Enterprise v20.2, shortened: © 2026 The MITRE Corporation. This work is reproduced and distributed with the permission of The MITRE Corporation. See the [terms of use](src/lib/attack/LICENSE-ATTACK.txt).
- **MITRE ATLAS™** v2026.12, shortened: © The MITRE Corporation, under the Apache License, Version 2.0. See the [notice](src/lib/attack/LICENSE-ATLAS.txt) and the [licence](src/lib/attack/LICENSE-APACHE-2.0.txt).

ATT&CK and ATLAS are trademarks of The MITRE Corporation. MITRE doesn't endorse this project and isn't affiliated with it.

## Chinese UI

<details>
<summary>Switch the dashboard and its messages to Chinese</summary>

- Add `?lang=zh` to any dashboard URL for Chinese, or `?lang=en` for English. The choice isn't saved, and there is no switch in the UI.
- `DASHBOARD_LANG=zh` sets the language of alert notifications and server messages.
- This README is also available [in Chinese](README.zh-CN.md).

</details>
