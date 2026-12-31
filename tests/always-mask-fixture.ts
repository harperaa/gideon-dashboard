import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { vi } from "vitest"
import type { GideonEvent } from "@/lib/types"
import { LiveUpstream } from "@/lib/server/live/upstream"
import { analysis, B, canary, ev, http, iso, SHA } from "./thread-events"

// A log in which the operator's own machines appear in every kind of event, and the
// dashboard's routes on top of it. All values are made up, and put together from parts.

export const IP = [10, 77, 3, 91].join(".")
export const IP6 = ["fd77", "12ab", "", "9c3e"].join(":")
export const RANGE = `${[172, 20, 0, 0].join(".")}/16`
export const IN_RANGE = [172, 20, 9, 17].join(".")
/** On the list by default, and nowhere else. */
export const SHARED = [100, 101, 5, 6].join(".")
export const DOMAIN = ["unlisted-lab", "net"].join(".")
export const HOST = `node7.${DOMAIN}`
export const USER = "caseyops"
export const PURGED = [10, 88, 1, 23].join(".")

export const VALUES = { IP, IP6, IN_RANGE, SHARED, HOST, USER, PURGED }
/** Nothing of this may be in an answer or a page. */
export const PRIVATE = [IP, IP.replaceAll(".", "[.]"), IP.replaceAll(".", "-"), IP6, "fd77", IN_RANGE, SHARED, "unlisted-lab", "node7", USER, PURGED]
/** Nothing may say whose the values are. */
export const MARKER = /owner|own[-_ ]?(?:ip|data|value|identifier)/i

export const T0 = Date.now() - 30 * 60_000
export const EVENTS: GideonEvent[] = [
  ev({ DateTime: iso(T0), ID: "s-own", SourceIp: IP, RemoteAddr: `${IP}:40000`, User: USER, Password: "example", Status: "Start", Msg: "New SSH Login Attempt" }),
  ev({ DateTime: iso(T0 + 1000), ID: "s-own", SourceIp: IP, User: USER, Command: `curl http://${HOST}/a.sh`, CommandOutput: `connected to ${IP6} for ${USER}@${HOST}` }),
  ev({ DateTime: iso(T0 + 2000), ID: "s-own", SourceIp: IP, User: USER, Status: "End" }),
  ev({ DateTime: iso(T0 + 3000), ID: "s-shared", SourceIp: SHARED, User: "root", Command: "id" }),
  ev({ DateTime: iso(T0 + 4000), ID: "s-other", SourceIp: B, User: "root", Command: `ping ${IP}; ssh ${USER}@${IN_RANGE}; nc ${PURGED} 80` }),
  http({
    DateTime: iso(T0 + 5000), ID: "req-6", SourceIp: IP6, RemoteAddr: `[${IP6}]:50000`, Description: `Front of ${HOST}`, HostHTTPRequest: HOST, TLSServerName: HOST, RequestURI: `/go?to=https://${HOST}/&ip=${IP}`,
    Headers: `[Key: Host, values: ${HOST}],`, HeadersMap: { Host: [HOST], "X-Forwarded-For": [IP, IN_RANGE] }, Body: `{"from":"${IP}","who":"${USER}"}`, UserAgent: `agent/1.0 (+https://${HOST})`,
  }),
  http({ DateTime: iso(T0 + 6000), ID: "req-7", SourceIp: IN_RANGE, RequestURI: "/login" }),
  ev({ DateTime: iso(T0 + 7000), ID: "s-own", SourceIp: IP, Status: "Interaction", Msg: "Artifact captured", ArtifactURLs: [`http://${HOST}/a.sh`], Artifact: { SHA256: SHA, SHA1: "b".repeat(40), MD5: "c".repeat(32), Size: 12, MIME: "text/x-shellscript", Source: `http://${HOST}/a.sh`, Filename: `${USER}.sh` } }),
  canary({ DateTime: iso(T0 + 8000), ID: "s-own", SourceIp: IP, Canary: { CanaryID: "backup-key", Type: "api_key", Label: `Key of ${USER} on ${HOST}`, Where: "http_header", FirstHit: true, HitCount: 1 } }),
  analysis({ DateTime: iso(T0 + 9000), ID: "s-own", SessionID: "s-own", SourceIp: IP, Analysis: { Status: "ok", Summary: `${USER} came from ${IP} and ${IP6}, then used ${HOST}.`, Risk: "high", IOCs: [IP, HOST], RelatedIDs: ["s-own"] } }),
]

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
const HEADERS = { origin: "http://localhost", "sec-fetch-site": "same-origin", "content-type": "application/json" }

/** Writes the log and the lists to a new directory, and gives access to them through the routes. */
export async function setup({ events = EVENTS, env = {} as Record<string, string>, root = os.tmpdir() } = {}) {
  const dir = fs.mkdtempSync(path.join(root, "always-mask-"))
  fs.mkdirSync(path.join(dir, "services"))
  fs.writeFileSync(path.join(dir, "services/web.yaml"), `apiVersion: v1\nprotocol: http\naddress: ":8080"\ndescription: Front of ${HOST}\n`)
  fs.writeFileSync(path.join(dir, "gideon.yaml"), `core:\n  logging:\n    logsPath: ${dir}/events.log\n`)
  fs.writeFileSync(path.join(dir, "events.log"), events.map((e) => JSON.stringify({ msg: "New Event", event: e }) + "\n").join(""))
  fs.writeFileSync(path.join(dir, "owner-identifiers.json"), JSON.stringify({ version: 1, ips: [IP6, RANGE], hostnames: [DOMAIN], usernames: [USER] }))
  fs.writeFileSync(path.join(dir, "own.purge.yaml"), `ips:\n  - ${PURGED}\n`)
  fs.writeFileSync(
    path.join(dir, "alert-history.json"),
    JSON.stringify([{ id: "h1", ruleId: "r1", ruleName: `Traffic from ${HOST}`, severity: "warning", firedAt: iso(T0), groups: [{ key: IP, count: 3 }, { key: B, count: 1 }], deliveries: [] }]),
  )
  vi.resetModules()
  // These outlive the modules, and would answer with the numbers of the log before. So would a
  // read of it that a page began last and that isn't done yet: callers share one that is under way.
  for (const k of ["__statsCache", "__statsSearchCache", "__eventsCache"]) Reflect.deleteProperty(globalThis, k)
  const all = {
    GIDEON_DIR: dir, GIDEON_SERVICES_DIR: path.join(dir, "services"), GIDEON_CORE_CONFIG: path.join(dir, "gideon.yaml"), GIDEON_LOG_FILE: path.join(dir, "events.log"), GIDEON_DEMO: "false",
    GIDEON_PURGE_FILE: path.join(dir, "own.purge.yaml"), GIDEON_PURGE_AUDIT: path.join(dir, "audit.log"), DASHBOARD_DATA_DIR: dir, DASHBOARD_GEO_FILE: "", LOKI_URL: "",
    DASHBOARD_OWNER_IDENTIFIERS: IP, DASHBOARD_OWNER_DEFAULTS: "", GIDEON_ANALYST_URL: "http://127.0.0.1:2114", GIDEON_ANALYST_TOKEN: "example-token",
    GIDEON_LIVE_EVENTS_URL: "", GIDEON_CANARY_URL: "", GIDEON_UPLOAD_URL: "", ...env,
  }
  for (const [k, v] of Object.entries(all)) vi.stubEnv(k, v)

  /** By path; the longest that fits is used. */
  const routes: Record<string, () => Promise<unknown>> = {
    "/api/events": () => import("@/app/api/events/route"),
    "/api/stats": () => import("@/app/api/stats/route"),
    "/api/artifacts": () => import("@/app/api/artifacts/route"),
    "/api/analyses": () => import("@/app/api/analyses/route"),
    "/api/threads": () => import("@/app/api/threads/route"),
    "/api/threads/attacker": () => import("@/app/api/threads/attacker/route"),
    "/api/threads/events": () => import("@/app/api/threads/events/route"),
    "/api/threads/related": () => import("@/app/api/threads/related/route"),
    "/api/threads/techniques": () => import("@/app/api/threads/techniques/route"),
    "/api/threads/drivers": () => import("@/app/api/threads/drivers/route"),
    "/api/threads/automation":() => import("@/app/api/threads/automation/route"),
    "/api/insights/ip": () => import("@/app/api/insights/ip/route"),
    "/api/insights/session": () => import("@/app/api/insights/session/route"),
    "/api/insights/context": () => import("@/app/api/insights/context/route"),
    "/api/alerts/history": () => import("@/app/api/alerts/history/route"),
    "/api/alerts/test-rule": () => import("@/app/api/alerts/test-rule/route"),
    "/api/config/services": () => import("@/app/api/config/services/route"),
    "/api/config/services/activity": () => import("@/app/api/config/services/activity/route"),
    "/api/config/core": () => import("@/app/api/config/core/route"),
    "/api/config/masking": () => import("@/app/api/config/masking/route"),
    "/api/config/otx": () => import("@/app/api/config/otx/route"),
    "/api/otx/counts": () => import("@/app/api/otx/counts/route"),
    "/api/config/opencti": () => import("@/app/api/config/opencti/route"),
    "/api/opencti/known": () => import("@/app/api/opencti/known/route"),
    "/api/opencti/open": () => import("@/app/api/opencti/open/route"),
    "/api/share": () => import("@/app/api/share/route"),
    "/api/purge": () => import("@/app/api/purge/route"),
    "/api/purge/count": () => import("@/app/api/purge/count/route"),
    "/api/purge/identifiers": () => import("@/app/api/purge/identifiers/route"),
    "/api/exposure": () => import("@/app/api/exposure/route"),
    "/api/analyst/ask": () => import("@/app/api/analyst/ask/route"),
    "/api/docs/ask": () => import("@/app/api/docs/ask/route"),
    "/api/notebook": () => import("@/app/api/notebook/route"),
    "/api/notebook/export": () => import("@/app/api/notebook/export/route"),
    "/api/canaries": () => import("@/app/api/canaries/route"),
    "/api/live": () => import("@/app/api/live/route"),
    "/api/mask": () => import("@/app/api/mask/route"),
  }
  /** Everything that was sent to the browser. */
  const sent: string[] = []
  const call = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const { NextRequest } = await import("next/server")
    const method = init.method ?? "GET"
    const pathname = url.split("?")[0]
    const req = new NextRequest(`http://localhost${url}`, { method, headers: HEADERS, signal: init.signal ?? undefined, ...(init.body != null && { body: String(init.body) }) })
    let handler: Handler | undefined
    let params: Record<string, string> = {}
    const [, id, ask] = /^\/api\/notebook\/investigations\/([^/]+)(\/ask)?$/.exec(pathname) ?? []
    const [, canaryId, hits] = /^\/api\/canaries\/([^/]+)(\/hits)?$/.exec(pathname) ?? []
    if (canaryId) {
      params = { id: decodeURIComponent(canaryId) }
      const route = hits ? import("@/app/api/canaries/[id]/hits/route") : import("@/app/api/canaries/[id]/route")
      handler = ((await route) as unknown as Record<string, Handler>)[method]
    } else if (id) {
      params = { id }
      const route = ask ? import("@/app/api/notebook/investigations/[id]/ask/route") : import("@/app/api/notebook/investigations/[id]/route")
      handler = ((await route) as unknown as Record<string, Handler>)[method]
    } else handler = ((await routes[pathname]?.()) as Record<string, Handler> | undefined)?.[method]
    if (!handler) return new Response("{}", { status: 503 })
    const res = await handler(req, { params: Promise.resolve(params) })
    if (pathname !== "/api/live") sent.push(await res.clone().text())
    return res
  }
  return {
    dir,
    sent,
    call,
    read: (file: string) => fs.readFileSync(path.join(dir, file), "utf8"),
    get: async <T = Record<string, unknown>>(url: string) => (await (await call(url)).json()) as T,
    post: async <T = Record<string, unknown>>(url: string, body: unknown, method = "POST") => {
      const res = await call(url, { method, body: JSON.stringify(body) })
      return { status: res.status, body: (await res.json()) as T }
    },
    cleanup: () => {
      vi.unstubAllEnvs()
      vi.unstubAllGlobals()
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}
export type Own = Awaited<ReturnType<typeof setup>>

/** gideon's event stream, with one event that is sent once a browser listens. */
export function fakeLive(event: GideonEvent) {
  const body = () =>
    new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ msg: "New Event", event })}\n\n`)) })
  const upstream = new LiveUpstream({ fetch: (async () => new Response(body(), { headers: { "Content-Type": "text/event-stream" } })) as typeof fetch, log: () => {}, idleCloseMs: 10 })
  ;(globalThis as unknown as { __liveUpstream?: LiveUpstream }).__liveUpstream = upstream
  return upstream
}
