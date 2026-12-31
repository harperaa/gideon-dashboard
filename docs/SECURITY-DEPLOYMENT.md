# Security deployment guide

How to run the Gideon dashboard without turning it into a way into your honeypot.

The dashboard can rewrite the honeypot's configuration and shows data written by attackers. Treat it as an admin tool: private network only, one trusted group of operators, as few permissions as possible.

Each section separates **what the dashboard does** (behaviour in this repository) from **what you should configure** (your job; nothing enforces it). All names, addresses and paths are placeholders. Replace them with your own.

1. [Network exposure](#1-network-exposure)
2. [Authentication and secrets](#2-authentication-and-secrets)
3. [The link between the dashboard and gideon](#3-the-link-between-the-dashboard-and-gideon)
4. [Container hardening](#4-container-hardening)
5. [Operator-only features](#5-operator-only-features)
6. [Updates and the pre-exposure checklist](#6-updates-and-the-pre-exposure-checklist)

## 1. Network exposure

### What the dashboard does

- Serves plain HTTP on port 3000. It has no TLS of its own.
- Listens on `127.0.0.1` only when started with `pnpm start` or `pnpm dev`. Only the environment variable `DASHBOARD_HOST` changes that. The Docker image sets it to `0.0.0.0`, because Docker can't forward a port to a container's own loopback: there, the address the port is published on decides who can reach it. Running `next start` directly bypasses this default and listens on every interface.
- Checks the login from the headers alone. A request with a body but without the right login is refused before any of the body is read into memory.
- After login, limits request bodies to 10 MiB for sample uploads and 4 MiB for everything else (413 above that). A body without a `Content-Length` gets a 411.
- Sends a strict Content-Security-Policy, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` and `Referrer-Policy: no-referrer` with every response. It doesn't send `Strict-Transport-Security`.

### What you should configure

**Never expose the dashboard to the internet**, not even with a password. Reach it only over a private network such as Tailscale.

1. Keep the port on localhost only. Without a container, run `pnpm start` and leave `DASHBOARD_HOST` unset. With Docker, always write the address:

   ```yaml
   ports: ["127.0.0.1:3000:3000"]
   ```

   `"3000:3000"` listens on every interface, and Docker's own firewall rules can bypass a host firewall such as ufw. [`deploy/docker-compose.yml`](../deploy/docker-compose.yml) publishes on localhost only; keep it that way. If a decoy needs port 3000 (the Grafana one does), use another local port, such as `127.0.0.1:3900:3000`.

2. Turn on MagicDNS and HTTPS certificates on the DNS page of the Tailscale admin console. Certificate names are published in public Certificate Transparency logs, so choose a machine name that gives nothing away.

3. Put `tailscale serve` in front, on the same host:

   ```bash
   tailscale serve --bg --https=443 http://127.0.0.1:3000
   tailscale serve status
   ```

   Operators then open `https://dashboard.example.ts.net`. HTTPS matters even inside the tailnet: the browser sends the dashboard password with every request.

4. **Never use Tailscale Funnel**, which publishes a service on the internet. `tailscale funnel status` must show nothing for this host. Leave the `funnel` attribute out of `nodeAttrs` in your policy file for this machine.

5. Allow only operators to reach the port. Access rules are deny-by-default and add up, so remove any broad "allow all" rule: a narrow rule next to it restricts nothing.

   ```json
   {
     "groups": {
       "group:operators": []
     },
     "tagOwners": {
       "tag:operator": ["autogroup:admin"]
     },
     "grants": [
       {
         "src": ["group:operators", "tag:operator"],
         "dst": ["192.0.2.10"],
         "ip": ["tcp:443"]
       }
     ]
   }
   ```

   Put your operators' logins in `group:operators`. `192.0.2.10` stands for the tailnet address of the dashboard's machine. The port is the one `tailscale serve` listens on, not 3000. Use `tag:operator` for shared operator machines, or leave it out.

Alternatively, publish the port on the machine's tailnet address (`"192.0.2.10:3000:3000"`) and allow `tcp:3000` in the grant. Traffic is still encrypted between the machines, but the browser sees plain HTTP. `tailscale serve` is the better choice.

Finally, test it from outside: the port must not answer on the machine's public IPv4 **and** IPv6 addresses.

## 2. Authentication and secrets

### What the dashboard does

- **Login: HTTP Basic auth only**, with one shared account from `DASHBOARD_USER` and `DASHBOARD_PASSWORD`. It covers every page and API route. Only static build files (`/_next/static`, `favicon.ico`) are served without it. User name and password are compared in constant time.
- **If either variable is missing or empty, nobody gets in.** Every request except those static files gets a 503, and the server logs a warning when it starts.
- `DASHBOARD_ALLOW_NO_AUTH=1` opens the dashboard without a login, but only under `pnpm dev`, only on a loopback address and only while no login is set. On any other address every request gets a 503, and the server logs a warning. A production build ignores it and logs a warning.
- **There are no sessions and no session cookies**, so there are no cookie flags to set, no logout and no session expiry. The browser remembers the password until it is closed. The only cookie stores whether the sidebar is open.
- There are no user accounts, roles or two-factor login, and failed logins are neither limited nor logged. Everyone who can log in can do everything.
- **Secrets come from environment variables only.** The dashboard doesn't support `*_FILE` variables and doesn't read `/run/secrets`.
- Its environment secrets are read on the server and never sent to the browser: the login, `GIDEON_LIVE_EVENTS_TOKEN`, `GIDEON_ANALYST_TOKEN`, `GIDEON_UPLOAD_TOKEN` and `GIDEON_CANARY_TOKEN`. The repository uses no `NEXT_PUBLIC_` variables.
- Secrets in `gideon.yaml` and the service files are shown as a status only (set or not set, and the variable name of a `${VAR}` reference). They can't be changed from the browser: saving keeps the values on disk.

Some sensitive values **do** reach the browser of a logged-in operator:

| Value | Where |
| --- | --- |
| Alert channel URLs, signing secrets, Telegram chat IDs and custom headers | Alerts page. Stored in plain text in `alerts.json` |
| Your own identifiers from `GIDEON_PURGE_FILE` | Core config page |
| A new canary's value | Once, right after it is created |

The API key for AlienVault OTX is not among them. It is entered on the Core config page and stored in `otx.key` in `DASHBOARD_DATA_DIR`, with mode 0600. After that, the page only says whether there is one. No answer, log line, error or export has any part of it, and it is never written to gideon's `.env`. The same holds for the OpenCTI token (`opencti.key`) and for the address of that server (`opencti.json`). The address reaches your browser in one way only: when you choose **Open in OpenCTI**, which sends the browser there.

### What you should configure

**Use long random values**, a different one for each secret:

```bash
openssl rand -hex 32
```

Stick to plain ASCII, with no colon in the user name.

**Keep them in a file that only its owner can read.** Docker Compose reads a file named `.env` next to the compose file:

```bash
install -m 0600 /dev/null .env
```

```dotenv
DASHBOARD_USER=operator
DASHBOARD_PASSWORD=<random value>
GIDEON_ANALYST_TOKEN=<random value>
```

Refer to each one as `${NAME:?message}`, as in [the example below](#compose-example). Compose then names the missing value and refuses to start, instead of starting a dashboard that only answers 503 or a feature without its token.

- Never commit the file, and never put a secret in the compose file, an image or a build argument.
- Never give a secret a name that starts with `NEXT_PUBLIC_`: Next.js copies such variables into the JavaScript every visitor downloads.
- Anyone who can use Docker on the host can read a container's environment with `docker inspect`. Treat Docker access as root access.

**Docker or Compose secrets** need a small wrapper, because the dashboard can't read the files itself. This one stops if the file is missing or empty:

```yaml
    secrets: [dashboard_password]
    command:
      - sh
      - -c
      - |
        set -e
        DASHBOARD_PASSWORD="$$(cat /run/secrets/dashboard_password)"
        export DASHBOARD_PASSWORD="$${DASHBOARD_PASSWORD:?is empty}"
        exec node scripts/serve.mjs start
```

Remove `DASHBOARD_PASSWORD` from `environment`, and define the secret at the top level of the compose file. A file-based Compose secret keeps the owner and mode it has on the host, so a 0600 file must belong to the container's user.

**Protect the data directory.** `DASHBOARD_DATA_DIR` holds `alerts.json` with the channel secrets, and the dashboard doesn't restrict that file's mode. Give the directory mode 0700. It also holds `ir-notebook.json` (mode 0600) with your investigations, which can include captured credentials. It is the only copy of your notes, so back it up, and protect the backup too. Back up `ir-notebook-marks.json` (mode 0600) with it: it has your highlights and the places of your comments, as positions and keyed hashes without any text. The key is in the same file, so someone who has the file can test guesses of short values, such as an address. Protect it like the notebook. With an OTX key set, `otx.key` (the key), `otx.json` (its state) and `otx-counts.json` (what was looked up) are there too, all with mode 0600. For OpenCTI there are `opencti.key` (the token), `opencti.json` (the server's address and state) and `opencti-known.json` (what was looked up), with the same mode. None of these needs a backup: leave them out of it, so that the key and the token aren't in there. `shared.json` (mode 0600) has what you shared to OTX, with OTX's IDs and, for each file, the addresses that left it. When you list one of those later, a purge removes the file's hash too. `shared.key` (mode 0600) belongs to it: a random key for the marks in it that tell which OTX account a pulse was shared with. The account's name or number isn't stored. When a purge takes something out of a share before OTX's ID of it is known, the record also gets one mark of all addresses and hashes that were sent, and one of the name if that was purged, to find the pulse by. The marks are deleted once the pulse is found or the record is deleted. `shared-opencti.json` (mode 0600) is the same for OpenCTI: what you shared, OpenCTI's IDs, the addresses that left each file, and marks made with the same key for the server and user it was shared with and for what was purged before its ID was known. The server's address isn't in it. Someone who has these files can test guesses of an address with them, so protect them like the notebook. Do back all three up, always together: without them, the dashboard can't remove anything from OTX or OpenCTI, and it would offer the same things again.

**Rotate secrets** on a schedule, when an operator leaves, and after any suspected leak:

| Secret | How |
| --- | --- |
| Dashboard login | Change it in `.env`, then run `docker compose up -d --force-recreate dashboard`. The old password stops working at once |
| gideon tokens | Change the token in gideon and in `.env`, restart gideon, then recreate the dashboard. The feature fails in between |
| LLM API key | Create a new key at the provider, save it on the LLM page (needs `GIDEON_ENV_FILE`) or in gideon's `.env`, restart gideon, then revoke the old key |
| Alert channels | Create a new webhook or secret at the provider, save it on the Alerts page, then revoke the old one |
| OTX API key | Get a new key in your OTX account settings, save it with **Replace key** on the Core config page, choose **Test key**, and make sure that OTX no longer accepts the old one. No restart is needed. **Remove key** deletes it with everything that was looked up, and ends all requests at once. The record of what you shared stays, but removing something from OTX needs a key of the same account |
| OpenCTI token | Generate a new token for the same user in OpenCTI, which shows it only once. Choose **Replace token or server** on the Core config page, leave the address empty, enter the token and choose **Save and test**. Until a test succeeds, earlier shares can't be matched with the token's user, so they can't be removed. Then revoke the old one in OpenCTI. No restart is needed. **Remove server and token** deletes both with everything that was looked up, also when the server is gone |

Variables are read when the process starts, and `docker compose restart` keeps the old ones. Recreate the container.

## 3. The link between the dashboard and gideon

### What the dashboard does

The browser never talks to gideon. The dashboard's server does, with these limits:

| Upstream | Setting | Token | Time limit | Largest answer read |
| --- | --- | --- | --- | --- |
| Analyst: questions | `GIDEON_ANALYST_URL` | Required | 30 s | 64 KiB |
| Analyst: static analysis of a file | Same | Same | 10 s | 1 MiB |
| Analyst: re-run an analysis | Same | Same | 10 s | 64 KiB |
| Sample upload | `GIDEON_UPLOAD_URL` | Required | 100 s | 16 KiB |
| Canary API | `GIDEON_CANARY_URL` | Required | 15 s | 4 MiB |
| Live events | `GIDEON_LIVE_EVENTS_URL` | Sent if set | Reconnects after 90 s of silence | Limited per event |
| Loki | `GIDEON_LOKI_URL` | **Not supported** | 60 s | **No limit** |

For all of them except Loki:

- The token goes only into the `Authorization` header, to the configured address. Redirects are refused, so it can't be passed on to another host.
- URLs that contain credentials, a query or a fragment are refused.
- Logs name the address and the status code, never the token or gideon's error text.

**AlienVault OTX** and **OpenCTI** are the only services that the dashboard asks about what is in the log, and the only ones it can share indicators with. OTX is off until an API key is set:

- Requests go to `https://otx.alienvault.com` only, on port 443 and over IPv4, with the key in the header `X-OTX-API-KEY`. Redirects aren't followed. An answer may take 15 s, with the time for reading it, and have 4 MiB. The dashboard's name, version and address aren't in the request, but OTX sees the public address it comes from, and which account asks.
- **What is sent to look something up**: the public source IP addresses that a page shows, and the SHA-256 of the files that a preview on the Share page could offer. One goes at a time, and at most 30 a minute. An answer is kept for 24 h, for up to 10,000 addresses and hashes. After an error or without an answer the next try waits 1 minute, then longer, up to an hour. The one with the fewest tries goes first, then the one that has waited longest, and while one that wasn't tried yet waits, the pause is 2 minutes at most. After a 429 it waits as long as OTX asks. A refused key stops all lookups until it is tested or replaced.
- **Links to OTX**: a count is a link to the address's page at OTX, which opens in a new tab. The server makes it, and only for an address that may be sent. Nothing is loaded from there until you click. Then your browser goes there, and OTX sees its address and, if you are signed in there, your account. It isn't told which page you came from.
- **What is sent when you share**: only what you check and confirm on the Share page. That is public IP addresses that ran a command or dropped a file, the SHA-256 of those files, the day an address expires, a name, the TLP marking, whether it is public, and fixed texts that are the same for everyone. No commands, credentials, URLs, session text, exact times, ports or names of services. Nothing is shared by itself.
  - Left out are: evidence less than 48 hours old, known research scanners, addresses and hashes that OTX calls false positives or has on its whitelist, those without a valid answer from OTX in the last 24 hours, incomplete files, and files that you uploaded or that a listed address left too.
  - The browser names rows of the preview by number, never by value. A confirmation works once, expires after 5 minutes, and is void when a list or the log says something else by then.
  - A pulse is not public unless you choose so, and a public one can only have TLP white or green. **What is public can be copied at once, and removing it doesn't undo that.**
  - Removing something sends only OTX's own IDs, so an address that you list later isn't sent again to have it removed. A purge does the same for what it deletes. If OTX doesn't answer, the IDs are kept as "removal pending" and the Share page has a button to try again.
  - Removing, and looking for a pulse, needs a key of the account it was shared with. OTX is asked whose key it is before each share and removal. With a key of another account nothing changes, and the page says so.
  - A share that ends without a clear answer isn't repeated. The page says so and lets you look for it. Only a pulse with exactly what was sent is taken for it, also after a purge. If there are several, nothing is changed, and you delete the extra ones on the OTX website. An answer that isn't exactly as OTX documents it counts as unclear, never as success.
- **The STIX 2.1 file** has the same contents and passes the same checks. It is made on the server and goes to your browser only.
- **What is never sent**: an address that isn't public, or that has an IPv4 address inside an IPv6 one; anything on the list of always masked values or in `GIDEON_PURGE_FILE`; this machine's own addresses; and addresses in the dashboard's environment, LLM settings, alert channels and OpenCTI address. An address counts however it is written there, for example in a host name such as `ip-192-0-2-1.example.com`, backwards as in reverse DNS, inside an IPv6 address, as a range, or in decimal, octal or hexadecimal numbers. When in doubt it isn't sent, so a few addresses that have nothing to do with yours may show no count. One function checks this right before each request.
- **If the lists aren't in order, nothing is sent**: when a file is damaged, too large, unreadable or gone, or an entry in `DASHBOARD_OWNER_IDENTIFIERS` is invalid, such as an address with a mistake in it. This is checked again before every request. The card on the Core config page says which. After you delete a list on purpose, remove the key and set it again.
- **Mistyped addresses**: the card warns when an entry looks like an IP address but isn't one, such as `203.0.113.999` or `203.0.113`. Such an entry protects nothing. The card says where it is and how many there are, not what it says. In the environment it also stops all sending.
- **After a change of a list**, everything that is stored is compared with it again. A page compares what it shows at once, and the rest follows in the background in short steps, so live events and other pages don't wait. A purge finishes the comparison before it says it is done. If it is cut off, the next page after a start compares everything. Reading the lists and writing the stored counts can't be split, which takes well under a tenth of a second for 10,000 entries.
- **The sensor's own addresses** have to be on the list, because attackers' data can name them. Nothing is sent before the environment has `DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED=true` (see below) and the list has at least one public address under **Mask-only IP addresses** or **Hostname**.
- Logs say that OTX refused the key, or stopped or started answering. They never have the key, an address or the text of an answer.

**OpenCTI** is a server that you choose. It is off until its address and an API token are set, and the first test succeeds:

- Requests are `POST` to `/graphql` at that address, over HTTPS with the usual certificate checks, and nothing turns those off. Redirects aren't followed. Connecting may take 5 s, all of it 15 s, and an answer may have 1 MiB. The token goes only into the `Authorization` header. Another server needs its token entered too, so a stored token never goes to a new address.
- **The address is checked**, so that it can't point the dashboard at something inside your network. A name is resolved once per request, every address it has must be allowed, and the connection goes to the very address that was checked. Loopback, link-local, metadata, multicast and reserved addresses are always refused. Private and shared (`100.64.0.0/10`) addresses are refused unless `DASHBOARD_OPENCTI_ALLOWED_PRIVATE_ADDRESSES` names them in the server's environment; the browser can't change that. List single addresses rather than ranges.
- **What is sent to look something up**: public source IP addresses and SHA-256 hashes of captured files that a page shows or, without an OTX key, that a preview on the Share page could offer, one at a time and at most 30 a minute. The rules for what is never sent, for lists that aren't in order and for the sensor's own addresses are the same as for OTX, and so is the function that checks them. `DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED=true` counts for both. Files that you uploaded, or that a listed address left too, aren't looked up. With Loki no file is, because telling them apart takes the whole log.
- What was found is kept for 24 h, for up to 10,000 values: whether it is known, three numbers and OpenCTI's ID. No text from OpenCTI is kept or shown.
- Without an answer the next try waits 1 minute, then longer, up to a day, so a server that is gone for good causes one line in the log and one on the card. A refused token, a missing permission or an unsupported version stops all lookups until a test succeeds.
- **What is written there**: only what you check on the Share page and confirm for OpenCTI. Looking something up and testing the connection write nothing. Sharing needs version 7.x from 7.261224.0 on. With an older 7.x nothing new can be shared, but the dashboard can still change what it shared before: you can remove it, **Look for it in OpenCTI** can set its expiry date again or remove it if the marking is missing, and a purge removes it there too, from the server's trash as well.
  - Each address or hash becomes one indicator with its STIX pattern, named after the value itself, with a fixed description, today's date, the marking TLP:AMBER and, for an address, the day it expires. No other object is created, no name of a pulse is sent, and the rules for what may be shared are the same as for OTX. At most 50 go at a time, one after the other.
  - Without an OTX key, sharing to OpenCTI needs a valid answer from OpenCTI in the last 24 hours for each item instead. The preview then says that OTX's false positive and whitelist flags weren't checked.
  - **Treat the server as somebody else's.** It may pass indicators to its own enrichment services, such as public lookup services, and to other servers. The marking asks people to limit that; it doesn't prevent it.
  - An indicator that the server already has is skipped and never changed, as far as the token's user can see it. OpenCTI doesn't say that there is one this user may not see. Sharing the same value then goes to that one, and OpenCTI adds the user to those who created it. The dashboard notices that in the answer, counts it as already there and leaves it alone.
  - If OpenCTI doesn't confirm the marking, the indicator is removed again and counts as failed. An answer that isn't exactly as documented counts as unclear and ends the share, and so does an error about only a part of the result. The Share page can then look for what this user created around that time. What it finds has to pass the same two checks: without the marking it is removed, and an address gets its expiry date again. The date is set only if nobody else has created, used or changed the indicator, which is read right before, and if its date is still the one that was found. Some changes by somebody else aren't noticed, and then the date is set all the same: one of only the date, made before the dashboard looked for the indicator, because that looks the same as a date set by the server; one of a field that the dashboard doesn't read; and one made in the moment between reading the indicator and setting the date. If others created it too, it stays as it is, and the page says that it is there. "Not found" means as far as this user can see: OpenCTI doesn't tell of an indicator that is hidden from it.
  - **Expiry**: OpenCTI's decay rules can replace the date when an indicator is created. The dashboard sets it again, reads it back, and shows what the server says. To keep decay out of it altogether, somebody with the right to can add a rule under **Settings > Customization > Decay rules > Decay exclusion rules** with the filter **Creator** set to the dashboard's user, and enable it.
  - **Removing** sends only OpenCTI's IDs. Right before it, the dashboard reads the indicator again, and deletes it only if this user alone created it, nothing is linked to it, its texts are unchanged and TLP:AMBER is its only marking. If the server added markings of its own when it was created, or it never got TLP:AMBER, it must still have the markings from then. Otherwise it stays, and the page says so. A change of another field by somebody else, or one in the moment between reading and deleting, can't be noticed. It is then deleted from the server's trash too. If the token may not do that, it stays in the trash, and the page says so.
  - **Removed** means that OpenCTI doesn't show the indicator any more, and that it confirmed the deletion to the dashboard or has the indicator in this user's own trash. OpenCTI gives the same answer for an indicator that is hidden from this user or that somebody else deleted. Without one of those two proofs, the page says that it can't be seen and may still be there. The dashboard notes that it asks before it does, and takes the note back when OpenCTI refuses or the request never left. After a lost answer or a crash of the dashboard only that note is left. On a server with a trash it isn't enough: unless the indicator is found in this user's trash, the page says that it can't be seen, also when the trash can't be read or not all of it is listed. On a server without a trash the note counts, so an indicator that was hidden from this user at just that time would be shown as removed.
  - A purge of your own data says when something stays or may still be at the server, also when that was known before, or when you delete the record of the share before the removal is done.
  - Removals, shares and purges wait for each other at each service, but one service doesn't wait for the other. What is being taken back from one isn't shared to the other, also while that isn't done yet.
  - With another server or user than the one it was shared with, nothing is changed. If you can't go back to those, the page can delete the record after a warning. What is at the server stays there.
- **The smallest permissions for the token**, all in OpenCTI under **Settings > Security**:
  1. **Roles**: create a role with **Allow token usage** and **Access knowledge**. That is enough for lookups. To share, add **Create / Update knowledge**; to remove what you shared, also **Delete knowledge**. It needs nothing else.
  2. **Groups**: create a group with this role. Its allowed markings have to include those of the entries you want to see, and TLP:AMBER to share. Set its maximum confidence level, which sharing needs.
  3. **Users**: create a user for the dashboard alone, preferably a service account, and put it in that group only. Nobody else should work with this user, because the dashboard takes what it created for its own.
  4. Open the user, choose **Generate Token** and give it an end date. OpenCTI shows the token only once. The card says when it expires, if OpenCTI tells.

  **Test connection** then says what is missing. It writes nothing, so it can't check the server's exclusion lists or mandatory fields. What the user may not see is shown as "No record".
- **A firewall** in front of the dashboard may have to allow the server first. Until then the card says that it can't be reached.

Files, relative to `GIDEON_DIR` unless noted:

| Path | Access |
| --- | --- |
| The event log (`core.logging.logsPath` or `GIDEON_LOG_FILE`) and `<log>.1`, its newest rotated file, unless that is a link or compressed | **Read only.** Only the separate purge command rewrites it |
| `configurations/gideon.yaml` | Read. Written by Core config and the persona picker |
| `configurations/services/` | Read. Files are created, changed, renamed and deleted by the Services, Decoy Content and LLM pages |
| Static analysis reports: `GIDEON_ANALYSIS_REPORTS_DIRECTORY`, else `core.analyst.reportsDirectory`, else `reports/` | **Read only**, one `<sha256>.json` at a time |
| `specs/` | Read. Written by the Infrastructure builder |
| Custom bait templates | File names only |
| `GIDEON_ENV_FILE` | Read. Written when an LLM API key is saved or removed |
| `GIDEON_PURGE_FILE` | Read. Written by the identifiers editor |
| `purge-run.json` next to it | Written when a purge of the log is confirmed, with the confirmed identifiers, mode `0600`. The purge command removes them from it when it is done |
| `GIDEON_RESTART_TRIGGER`, `GIDEON_PURGE_TRIGGER` | Written, to ask the host for a restart or a purge (the second only with `GIDEON_PURGE_TRIGGER_ENABLED=true`) |
| `DASHBOARD_DATA_DIR` | Read and written: alert rules and history, LLM settings, IR notebook, audit log, OTX key and counts, OpenCTI address, token and results, what was shared |

**Raw samples:**

- The dashboard **never serves the bytes of a captured file**. There is no download button and no download API, with or without a warning. The Artifacts page shows metadata (hashes, size, type and source) and gideon's analysis results.
- It never opens gideon's quarantine.
- Uploading works in one direction. The file is passed to gideon from memory, never written to disk by the dashboard's own code and never previewed.

**Static analysis reports** describe a sample and quote strings from it, but don't contain the file. For each file, the dashboard uses the first source that has one:

1. gideon's analyst API, when `GIDEON_ANALYST_URL` is set and gideon's version offers it.
2. The report file on disk. The name is built only from a checked SHA-256. The report must be a regular file of at most 1 MiB, in a real directory rather than a link, and must name the same SHA-256.
3. The analysis event in the log.

gideon makes the report files readable by its own user only. If the dashboard runs as another user, it skips the file and logs `static report: cannot be read`.

### What you should configure

- **Bind gideon's APIs to loopback or a private network**, never to a public address. The Exposure page warns about control-plane listeners that aren't on loopback or have no token.
- **Inside a container, `127.0.0.1` is the container itself.** Put both containers on an internal Docker network and use the service name, such as `http://gideon:2114`. gideon must then listen on its container address, so the Exposure page warns; that is acceptable only while the API's port isn't published on the host.
- Set a token for live events too, and a different token for each API. Leave the URL of a feature you don't use empty: that turns it off.
- Use `https://` for any upstream on another machine.
- Loki gets no credentials from the dashboard. Keep it on the private network.
- **Mount the event log read-only.** Run the purge command on the host, not in the dashboard's container.
- **Before you set an OTX key or an OpenCTI server**, put every public IPv4 and IPv6 address and every host name of the sensor on the list of always masked values, the addresses under **Mask-only IP addresses**. Then set `DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED=true` and recreate the container. Only exactly `true` counts. Update the list first whenever the sensor gets a new address.
- **For static analysis, prefer the analyst API.** It needs no mount and no shared user. If your gideon doesn't offer it, mount the reports directory **read-only** and run the dashboard's container with gideon's UID. Otherwise leave the reports out.
- **Never mount the quarantine**, not even read-only: the dashboard never reads stored samples. This matters most when it runs with gideon's UID, which can read them. Mount single directories instead of all of `GIDEON_DIR`, which may contain the quarantine. To examine a sample, take it from gideon's host straight to an isolated analysis machine.
- [`deploy/docker-compose.yml`](../deploy/docker-compose.yml) follows these rules. From gideon it mounts only `configurations/` and `logs/`, both read-only; only the dashboard's own data directory is writable. Saving from the browser, the Infrastructure builder's `specs/`, LLM API keys, restarts and purges are therefore off. The file has a commented-out line for each, so turn on only what you use.
- **Mount the configuration read-only if you only monitor.** Everything can still be viewed, and saving fails with an error. To edit from the browser, make only `configurations/` writable.
- Mount directories, not single files. That goes for the log too: with its directory, the dashboard also finds the newest rotated file, and a log that was renamed or replaced. Configuration files are replaced by renaming, which fails on a single-file mount. For `GIDEON_ENV_FILE` this means its whole directory must be writable, so move gideon's `.env` out of `GIDEON_DIR` into a directory of its own first. Leave it unset unless you manage the LLM key from the dashboard.

## 4. Container hardening

### What the dashboard does

- The [`Dockerfile`](../Dockerfile) sets no user, so **the container runs as root unless you say otherwise**. It works as the unprivileged `node` user (UID 1000) on a read-only root filesystem.
- Next.js needs `/app/.next/cache` for its cache. Writable `/tmp` is a sensible addition. The dashboard's own data goes to `DASHBOARD_DATA_DIR`.
- It never needs the Docker socket and never runs gideon. A restart is a small trigger file that a systemd unit on the host watches (see [`deploy/`](../deploy)).
- Two settings limit how much of the log is kept in memory:

  | Variable | Default | Limits |
  | --- | --- | --- |
  | `GIDEON_LOG_MAX_BYTES` | `67108864` (64 MiB) | Bytes read from the end of the log, and the rest from the end of `<log>.1` |
  | `GIDEON_LOG_MAX_EVENTS` | `100000` | Events kept of both files together, oldest dropped first |

  A rotated file doesn't add to them: before a new log is read, older events are dropped as far as its size leaves no room for them. The limits are for what is kept. While many new lines are read at once, more events than that can be in memory for a moment, with or without a rotated file. They don't apply to Loki. Parsed events take more memory than their size in the log.
- There is no health check endpoint. Without the login, every page answers 401, or 503 when no login is configured.

### What you should configure

- Run as a non-root user with a read-only root filesystem, no capabilities and `no-new-privileges`.
- **Never mount `docker.sock`.** It gives control of the whole host.
- Set a memory limit, and `--max-old-space-size` well below it. Request bodies and file buffers live outside the JavaScript heap and need the rest.
- Lower the two log limits along with the memory. Lower them again if the container is restarted for using too much.

### Compose example

This one only monitors. Nothing of gideon's is writable.

```yaml
services:
  dashboard:
    build: .
    image: gideon-dashboard:local
    restart: unless-stopped

    user: "1000:1000"
    read_only: true
    tmpfs:
      - /tmp:size=64m,mode=1777
      - /app/.next/cache:size=64m,uid=1000,gid=1000,mode=0700
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    mem_limit: 1g
    pids_limit: 256

    # Localhost only. "tailscale serve" on the host goes in front of it.
    ports: ["127.0.0.1:3000:3000"]
    networks: [edge, gideon-api]

    environment:
      NODE_OPTIONS: --max-old-space-size=640
      DASHBOARD_USER: ${DASHBOARD_USER:?set DASHBOARD_USER}
      DASHBOARD_PASSWORD: ${DASHBOARD_PASSWORD:?set DASHBOARD_PASSWORD}
      DASHBOARD_DATA_DIR: /app/data
      GIDEON_DIR: /gideon
      GIDEON_DEMO: "false"
      GIDEON_LOG_MAX_BYTES: "33554432"
      GIDEON_LOG_MAX_EVENTS: "50000"
      # Optional features. Remove what you don't use.
      GIDEON_ANALYST_URL: http://gideon:2114
      GIDEON_ANALYST_TOKEN: ${GIDEON_ANALYST_TOKEN:?set GIDEON_ANALYST_TOKEN}

    volumes:
      # Remove ":ro" here to edit the configuration from the browser.
      - ./gideon/configurations:/gideon/configurations:ro
      - ./gideon/logs:/gideon/logs:ro
      # Only for static analysis without the analyst API. Needs gideon's UID in "user" and "tmpfs".
      # - ./gideon/reports:/gideon/reports:ro
      - ./dashboard-data:/app/data

    logging:
      driver: json-file
      options: { max-size: "20m", max-file: "3" }

networks:
  edge: {}
  # Shared with gideon's container. No route to the internet.
  gideon-api:
    name: gideon-api
    internal: true
```

- Before the first start, create `dashboard-data` with owner 1000 and mode 0700. UID 1000 must also be able to read the log and the configuration. Give it that access through a group or an ACL, not by making the files readable for everyone.
- The log is found through `core.logging.logsPath` in `gideon.yaml`, relative to `GIDEON_DIR`. The example expects a file inside `logs/`. Set `GIDEON_LOG_FILE` to its path in the container if yours is elsewhere.
- Attach gideon's container to the `gideon-api` network as well.
- `GIDEON_DEMO: "false"` keeps an unreadable log from being hidden behind demo data.
- The memory figures are starting points, not guarantees. Watch real use with `docker stats`.
- The dashboard can still reach the internet through `edge`, which alert channels, the LLM connection test, AlienVault OTX and OpenCTI need. If you use none of them, block outgoing traffic from it at the host's firewall. For OTX alone, allow DNS and TCP port 443 to `otx.alienvault.com`; IPv4 is enough. For OpenCTI, allow the port of your server. Until then the test on the Core config page says that it can't be reached.

## 5. Operator-only features

### What the dashboard does

**Every request that changes something passes an origin check.** Browsers send Basic auth credentials with cross-site requests too, so the dashboard also requires the request to come from its own pages (`Sec-Fetch-Site`, or `Origin` matching the host). Anything else gets 403. This stops other websites from acting through an operator's browser; it doesn't limit an operator.

Limits per minute:

| Feature | Per client | All clients |
| --- | --- | --- |
| Ask the analyst, including from the Documentation page | 6 | 20 |
| Re-run an analysis | 3 | 6 |
| Load a static analysis | 60 | 120 |
| Upload a sample (two at a time, at most 10 MiB each) | 6 | 10 |
| Canaries: create or revoke | 10 | 20 |
| Canaries: read | 20 | 30 |
| LLM settings | — | 30 |
| LLM connection test | — | 10 |
| Purge: number on the button | 30 | 90 |
| Purge: preview or confirm | — | 5 |
| Purge: save identifiers | — | 10 |
| OTX key: set, test or remove | — | 10 |
| OTX lookups, by the dashboard itself | — | 30 |
| OpenCTI server: set, test or remove | — | 10 |
| OpenCTI lookups, by the dashboard itself | — | 30 |
| Share: preview, confirm, remove, look for | — | 20 |
| Core config, services, persona, decoys, specs, alerts and test messages, restart | **No limit** | **No limit** |

- Counts are kept in memory and start again with the process. A client is told apart by the first address in `X-Forwarded-For`. Someone who reaches the port directly can fake that, but not get past the limit for all clients.
- A purge needs a preview first. Its confirmation token works once and expires after 5 minutes. It deletes only the rows that were confirmed, and nothing is ever purged without a confirmation. The purge command follows the same selection and refuses one that is damaged or more than an hour old. With `--confirmed`, it also deletes nothing when `purge-run.json` is missing; without that flag, it then purges the whole list. The dashboard writes the trigger only with `GIDEON_PURGE_TRIGGER_ENABLED=true`, always after that file, and refuses another confirmation while one is waiting. If the purge command fails, it says that the purge is not complete, and so does the popup, which then accepts another confirmation. It also fails when the directory of the log can't be read, or when the log is rotated and the files don't settle within about a minute (30 seconds for a log that was copied but not emptied yet).
- **Run the purge and the rotation of the log under the same lock**, so that they never run at the same time. The units in [`deploy/examples`](../deploy/examples) do so with `flock`. The purge command's own checks are a safety net, not a replacement for the lock. Without it, a listed line can stay in the log until the next purge, lines can be there twice, and in rare cases lines are lost, also when the command reports success. After a purge that failed during a rotation, the next one can be refused for up to ten minutes.
- **The Documentation page's chat** uses the same analyst API, token and rate limit. It sends the question with matching parts of the documentation, and no session or file data.
- **Re-running an analysis** asks gideon to analyse a stored file again, after the operator confirms it in a dialog. It uses the analyst API and its token, and can cost a request to the model. gideon only queues the file, and its model gets the static report, not the file. It needs a gideon version with this endpoint and a running `gideon analyze`; otherwise the dashboard says so.
- **The dashboard can't start a detonation.** It edits gideon's detonation settings and shows results found in the log.
- **Only purges and shares are audited** (time, action and counts, never values). No record is kept of who changed the configuration, uploaded a file, re-ran an analysis or asked a question.

**Everything from an attacker is untrusted**: user names, passwords, commands, URLs, headers, file names, file types, session IDs, and the strings and indicators in a static analysis.

- The UI renders it as text, never as HTML or Markdown. Many views also make control characters and invisible or direction-changing characters visible.
- Addresses found in attacker data are never turned into links. Some values, such as an IP, link to a filtered view **inside** the dashboard. The exceptions are AlienVault OTX and OpenCTI, and only once they are set up. Public source IPs are looked up at both. Hashes of captured files are looked up at OpenCTI when a page shows them, and at OTX only when you make a preview on the Share page. The panel of such an IP has a link to its page at both, a file only to OpenCTI. Opening it shows your browser's address to that service.
- **Text from OTX is untrusted too**: anyone can publish a pulse. At most 10 names of 120 characters are shown per address, as text without links. A name with the key or a listed value in it isn't kept. The counts and names change no score, verdict or alert, and the analyst doesn't get them.
- **Model output is untrusted too.** The analyst reads attacker input, which can contain instructions meant for it. Its answers and analyses are shown as text, without links.
- Alert messages for chat services are cut to one line per value and escaped. The generic webhook sends event data as it is.

### What you should configure

- Give access only to people you would let edit the honeypot's files. There is no read-only role; read-only mounts are the closest thing to one.
- Don't act on an analysis alone. Check it against the events before you block, report or publish anything.
- Before you share, open the thread of each address and make sure that it isn't your own test, a customer or a service many people use. Others may block what you share.
- Don't copy commands or URLs from an event into a terminal or browser on your workstation.
- Upload only samples you may store, and handle them as live malware before and after.
- Treat the receiver of a generic webhook as a consumer of hostile data. Set a signing secret and check `X-Gideon-Signature`.
- Enter only LLM and webhook addresses you trust: the server connects to whatever an operator types there, including private addresses.
- Leave `GIDEON_RESTART_TRIGGER` and `GIDEON_PURGE_TRIGGER` unset unless you use them, and mount only the trigger directory for them. Set `GIDEON_PURGE_TRIGGER_ENABLED=true` only when the host runs the purge command with `--confirmed`.
- For a record of who did what, use logs from your private network or a reverse proxy, and back up `configurations/`.

## 6. Updates and the pre-exposure checklist

### What the dashboard does

- Dependencies are locked in `pnpm-lock.yaml`, and the image installs exactly those versions.
- The project publishes no ready-made image: you build your own. The Dockerfile uses the tag `node:22-alpine`, not a digest, so two builds can differ.
- It doesn't check for updates.

### What you should configure

- **Pin images by digest.** Find the base image's digest, then use it in both `FROM` lines of your copy of the Dockerfile:

  ```bash
  docker buildx imagetools inspect node:22-alpine
  ```

  ```dockerfile
  FROM node:22-alpine@sha256:<digest> AS build
  ```

  If you push your build to a registry, deploy it as `<image>@sha256:<digest>`, not by tag.
- A pinned image gets no security fixes by itself. Update the digest and rebuild at least once a month, and promptly for security releases of Node.js or Next.js.
- Run `pnpm audit --prod` before each build. Review dependency updates, and keep the lockfile committed.
- Update gideon, Docker, Tailscale and the host as well.
- Keep the previous image so that you can go back, and repeat the checklist after each update.

### Pre-exposure checklist

**Network**

- [ ] The port is published on `127.0.0.1` or the tailnet address, never as `"3000:3000"`.
- [ ] From outside, the port doesn't answer on the public IPv4 and IPv6 addresses.
- [ ] `tailscale serve status` shows the dashboard, and `tailscale funnel status` shows nothing.
- [ ] Only `group:operators` or `tag:operator` can reach it, and no "allow all" rule is left. A device outside that group was refused.
- [ ] The dashboard opens over HTTPS, and the machine name gives nothing away.

**Login and secrets**

- [ ] `DASHBOARD_USER` and `DASHBOARD_PASSWORD` are both set. `curl -i http://127.0.0.1:3000/` on the host answers **401**. A 503 means that the login isn't configured.
- [ ] Every secret is random, used once, and not `change-me`.
- [ ] Secret files have mode 0600, the data directory has 0700, and neither is in Git.
- [ ] No variable starting with `NEXT_PUBLIC_` holds a secret.
- [ ] You know how to rotate each secret.
- [ ] With an OpenCTI server: its token belongs to a user for the dashboard alone, with no more than the permissions listed under **OpenCTI** in section 3.
- [ ] With an OTX key or an OpenCTI server: every address and host name of the sensor is on the list of always masked values, `DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED=true` was set after that, and the card on the Core config page lists no problem.

**gideon**

- [ ] gideon's APIs listen on loopback or the internal network, each with its own token, and their ports aren't published.
- [ ] You have read every warning on the Exposure page.
- [ ] The log is mounted read-only. The configuration is too, unless you edit it from the browser.
- [ ] Neither the quarantine nor all of `GIDEON_DIR` is mounted, only single directories. Besides the dashboard's own data directory, only what you turned on is writable.
- [ ] The reports are mounted read-only, or not at all.

**Container**

- [ ] It runs as a non-root user with a read-only root filesystem, `cap_drop: ALL` and `no-new-privileges`.
- [ ] `docker.sock` isn't mounted.
- [ ] A memory limit is set, with `--max-old-space-size` below it.
- [ ] The dashboard shows real events, not demo data.

**Operation**

- [ ] The base image is pinned by digest, and someone is responsible for updates.
- [ ] `configurations/` and the data directory are backed up.
- [ ] Every operator knows that event data, samples and model output are untrusted.
