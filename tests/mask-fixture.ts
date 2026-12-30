import fs from "node:fs/promises"
import path from "node:path"
import { vi } from "vitest"
import YAML from "yaml"

// A gideon whose every setting names something of its operator, and the dashboard's
// routes on top of it. All values are made up: private addresses, and names put together
// from parts, because the documentation ones would not be masked.

export const V4 = [10, 66, 7, 42].join(".")
export const V6 = ["fd12", "3456", "789a", "", "1a2b"].join(":")
export const DOMAIN = ["unlisted-lab", "net"].join(".")
export const HOST = `node7.${DOMAIN}`
export const EMAIL = `casey@${DOMAIN}`
export const USER = "caseyops"
export const SECRET = "EXAMPLE-SECRET"
const DIR = "/srv/casey/private"

/** Nothing of this may ever reach the browser while it is masked. */
export const PRIVATE = [V4, V4.replaceAll(".", "\\."), "10.66", V6, "fd12", "unlisted-lab", "node7", "casey", "/srv", "private/", SECRET]

const YAML_FILES: Record<string, string> = {
  "gideon.yaml": `# Runs on ${HOST} (${V4}), ask ${EMAIL}
core:
  logging:
    debug: false
    debugReportCaller: false
    logDisableTimestamp: true
    logsPath: ${DIR}/events.log # on ${V6}
  tracings:
    rabbit-mq:
      enabled: true
      uri: amqp://${USER}:${SECRET}@${HOST}:5672/
    liveEvents:
      enabled: true
      listenAddress: "${V4}:2113"
      bearerToken: ${SECRET}
  prometheus:
    enabled: true
    path: /metrics
    port: "[${V6}]:2112"
  artifacts:
    enabled: true
    directory: ${DIR}/quarantine
  analyst:
    enabled: true
    provider: openai
    model: example-model
    host: https://${HOST}/v1/chat
    apiKey: ${SECRET}
  persona:
    name: ${HOST}
    directory: ${DIR}/personas
    overrides:
      domain: ${DOMAIN}
  custom:
    note: call ${EMAIL} at ${V4}
`,
  "services/web.yaml": `# On ${HOST}
apiVersion: v1
protocol: http
address: "${V4}:8080"
description: Front of ${HOST}
tlsCertPath: ${DIR}/web.pem
tlsKeyPath: ${DIR}/web.key
trustedProxies:
  - ${V4}/24
  - ${V6}
commands:
  - regex: ^/status$
    handler: "<a href='https://${HOST}/x?u=1'>${EMAIL}</a> ${V4}"
    headers:
      - "Location: https://${HOST}/login"
  - regex: ^/(.*)$
    plugin: LLMHoneypot
fallbackCommand:
  handler: see ${HOST}
plugin:
  llmProvider: openai
  llmModel: example-model
  host: http://${V4}:11434/api/chat
  openAISecretKey: ${SECRET}
  prompt: You are ${HOST}, run by ${EMAIL}.
`,
  "services/files.yaml": `apiVersion: v1
protocol: ftp
address: ":2121"
description: Files at ${V4}
ftp:
  passivePorts: 50000-50019
  files:
    - path: /etc/${HOST}.conf
      content: "server ${V4} ${V6} ${EMAIL}"
    - path: /readme.txt
      content: hello
`,
  "services/agent.yaml": `apiVersion: v1
protocol: mcp
address: ":8000"
description: Tools
tools:
  - name: lookup
    description: Asks ${HOST}
    params:
      - name: server
        description: such as ${V4}
    handler: "connected to ${V6}"
`,
  "specs/lab.yaml": `apiVersion: "v1"
persona:
  name: own-company
  directory: ${DIR}/personas
  overrides:
    domain: ${DOMAIN}
    employees:
      - name: Example Person
        username: ${USER}
ports:
  basePort: 9000
  services:
    share: 2199
modules:
  - module: wordpress
    name: web
    bait:
      - template: passwords
        path: /${HOST}/passwords.txt
  - module: ftp-fileserver
    name: share
bait:
  - service: web
    template: finance-report
    path: /${HOST}/report.txt
canaries:
  - label: ${EMAIL}
    type: credential
    service: web
    path: /it/${HOST}.txt
`,
  "own.purge.yaml": `ips:
  - ${V4}
  - ${V6}
usernames:
  - ${USER}
userAgents:
  - ${USER}-agent/1.0
strings:
  - ${HOST}
`,
}
const JSON_FILES: Record<string, object> = {
  "alerts.json": {
    rules: [
      {
        id: "r1", name: `Traffic from ${V4}`, enabled: true, severity: "warning", window: "5m", thresholdOp: "gte", threshold: 1, groupBy: "SourceIp", intervalSeconds: 60, cooldownMinutes: 30, channels: ["c1", "c2"],
        conditions: [{ field: "SourceIp", op: "eq", value: V4 }, { field: "User", op: "neq", value: USER }, { field: "RequestURI", op: "regex", value: `^https://${HOST.replaceAll(".", "\\.")}/` }],
      },
    ],
    channels: [
      { id: "c1", name: `Hook on ${HOST}`, type: "webhook", enabled: true, url: `https://${HOST}/hooks/${SECRET}?key=${SECRET}`, secret: SECRET, headers: { Authorization: `Bearer ${SECRET}` } },
      { id: "c2", name: "Phone", type: "telegram", enabled: true, url: `https://api.example.com/bot${SECRET}/sendMessage`, chatId: "-1009876543" },
    ],
  },
  "llm.json": {
    activeProfile: "aaaa0001",
    profiles: [
      { id: "aaaa0001", name: `Box ${V4}`, provider: "ollama", model: "example-model", host: `http://${V4}:11434/api/chat`, keyVar: "LLM_PROFILE_AAAA0001_API_KEY" },
      { id: "aaaa0002", name: "Hosted", provider: "openai", model: "example-model", host: `https://${USER}:${SECRET}@${HOST}/v1`, keyVar: "LLM_PROFILE_AAAA0002_API_KEY" },
    ],
    rateLimitEnabled: false,
    rateLimitRequests: 5,
    rateLimitWindowSeconds: 30,
    excluded: ["web.yaml"],
  },
}
export const FILES = [...Object.keys(YAML_FILES), ...Object.keys(JSON_FILES)]

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
type Routes = [pattern: RegExp, params: string[], module: Record<string, Handler>][]

/** Writes the fixture to a new directory, and gives access to it through the routes. */
export async function setupMasked(base: string) {
  const d = await fs.mkdtemp(path.join(base, "case-"))
  for (const sub of ["services", "specs"]) await fs.mkdir(path.join(d, sub))
  for (const [f, text] of Object.entries(YAML_FILES)) await fs.writeFile(path.join(d, f), text)
  for (const [f, value] of Object.entries(JSON_FILES)) await fs.writeFile(path.join(d, f), JSON.stringify(value))
  await fs.writeFile(path.join(d, ".env"), `LLM_PROFILE_AAAA0001_API_KEY=${SECRET}\nLLM_PROFILE_AAAA0002_API_KEY=${SECRET}\n`, { mode: 0o600 })
  const event = { DateTime: new Date(Date.now() - 60_000).toISOString(), Protocol: "HTTP", Description: `Front of ${HOST}`, SourceIp: "203.0.113.10", ID: "req-1", Status: "Stateless", Msg: "HTTP New request", HTTPMethod: "GET", RequestURI: "/status" }
  const events = [event, { ...event, ID: "req-2", Description: "Another service", SourceIp: "198.51.100.20" }]
  await fs.writeFile(path.join(d, "events.log"), events.map((e) => JSON.stringify({ msg: "New Event", event: e }) + "\n").join(""))
  const env = {
    GIDEON_DIR: d,
    GIDEON_SERVICES_DIR: path.join(d, "services"),
    GIDEON_CORE_CONFIG: path.join(d, "gideon.yaml"),
    GIDEON_LOG_FILE: path.join(d, "events.log"),
    GIDEON_ENV_FILE: path.join(d, ".env"),
    GIDEON_PURGE_FILE: path.join(d, "own.purge.yaml"),
    GIDEON_PURGE_AUDIT: path.join(d, "audit.log"),
    GIDEON_DEMO: "false",
    DASHBOARD_DATA_DIR: d,
    DASHBOARD_PUBLIC_ENDPOINT_LABEL: `Edge ${V4} (${HOST})`,
  }
  vi.resetModules()
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)

  const routes = [
    [/^\/api\/config\/core$/, [], await import("@/app/api/config/core/route")],
    [/^\/api\/config\/reveal$/, [], await import("@/app/api/config/reveal/route")],
    [/^\/api\/config\/masking$/, [], await import("@/app/api/config/masking/route")],
    [/^\/api\/config\/otx$/, [], await import("@/app/api/config/otx/route")],
    [/^\/api\/config\/opencti$/, [], await import("@/app/api/config/opencti/route")],
    [/^\/api\/config\/bait$/, [], await import("@/app/api/config/bait/route")],
    [/^\/api\/config\/persona$/, [], await import("@/app/api/config/persona/route")],
    [/^\/api\/config\/decoys$/, [], await import("@/app/api/config/decoys/route")],
    [/^\/api\/config\/decoys\/([^/]+)$/, ["file"], await import("@/app/api/config/decoys/[file]/route")],
    [/^\/api\/config\/services$/, [], await import("@/app/api/config/services/route")],
    [/^\/api\/config\/services\/activity$/, [], await import("@/app/api/config/services/activity/route")],
    [/^\/api\/config\/services\/([^/]+)$/, ["file"], await import("@/app/api/config/services/[file]/route")],
    [/^\/api\/config\/services\/([^/]+)\/content$/, ["file"], await import("@/app/api/config/services/[file]/content/route")],
    [/^\/api\/infrastructure$/, [], await import("@/app/api/infrastructure/route")],
    [/^\/api\/infrastructure\/([^/]+)$/, ["file"], await import("@/app/api/infrastructure/[file]/route")],
    [/^\/api\/alerts$/, [], await import("@/app/api/alerts/route")],
    [/^\/api\/alerts\/test-rule$/, [], await import("@/app/api/alerts/test-rule/route")],
    [/^\/api\/alerts\/test-channel$/, [], await import("@/app/api/alerts/test-channel/route")],
    [/^\/api\/llm$/, [], await import("@/app/api/llm/route")],
    [/^\/api\/llm\/test$/, [], await import("@/app/api/llm/test/route")],
    [/^\/api\/llm\/profiles$/, [], await import("@/app/api/llm/profiles/route")],
    [/^\/api\/llm\/profiles\/([^/]+)$/, ["id"], await import("@/app/api/llm/profiles/[id]/route")],
    [/^\/api\/llm\/profiles\/([^/]+)\/activate$/, ["id"], await import("@/app/api/llm/profiles/[id]/activate/route")],
    [/^\/api\/exposure$/, [], await import("@/app/api/exposure/route")],
    [/^\/api\/purge\/identifiers$/, [], await import("@/app/api/purge/identifiers/route")],
  ] as unknown as Routes

  /** Everything that was sent to the browser, except for revealed values. */
  const sent: string[] = []
  const call = async (url: string, init: RequestInit = {}): Promise<Response> => {
    for (const [pattern, names, module] of routes) {
      const m = pattern.exec(url.split("?")[0])
      const handler = m && module[init.method ?? "GET"]
      if (!handler) continue
      const headers = { origin: "http://localhost", "sec-fetch-site": "same-origin", "content-type": "application/json" }
      const params = Promise.resolve(Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(m[i + 1])])))
      const { NextRequest } = await import("next/server")
      const req = new NextRequest(`http://localhost${url}`, { method: init.method ?? "GET", headers, ...(init.body != null && { body: String(init.body) }) })
      const res = await handler(req, { params })
      if (!url.endsWith("/reveal")) sent.push(await res.clone().text())
      return res
    }
    return new Response("{}", { status: 503 })
  }
  return {
    routes,
    sent,
    call,
    json: async <T = Record<string, unknown>>(url: string, method = "GET", body?: unknown) => {
      const res = await call(url, { method, ...(body !== undefined && { body: JSON.stringify(body) }) })
      return { status: res.status, body: (await res.json()) as T }
    },
    text: (file: string) => fs.readFile(path.join(d, file), "utf8"),
    /** The parsed file. */
    read: async (file: string) => YAML.parse(await fs.readFile(path.join(d, file), "utf8")),
  }
}
export type Masked = Awaited<ReturnType<typeof setupMasked>>
