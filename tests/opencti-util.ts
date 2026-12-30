import type http from "node:http"
import fs from "node:fs"
import path from "node:path"
import type { GideonEvent } from "@/lib/types"
import { setup, type Own } from "./always-mask-fixture"
import { json, LISTS, pub, standIn, type Reply, type StandIn } from "./otx-util"

// The dashboard on top of a local stand-in for OpenCTI. As with OTX, code outside a production
// build talks to nothing else, and takes 203.0.113.0/24 and 2001:db8::/32 for public addresses.

export const TOKEN = "example-token-0123456789"
/** What the operator typed. The stand-in is asked instead of it. */
export const SERVER = `https://${pub(150)}`
export const VERSION = "7.261229.0"

export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
export const listOf = (nodes: unknown[]) => ({ edges: nodes.map((node) => ({ node })), pageInfo: { globalCount: nodes.length } })
const total = (globalCount: number) => ({ pageInfo: { globalCount } })
/** An answer to a lookup: one entry with this many reports and indicators, or none. */
export const entry = (reports: number, indicators = 0, score: number | null = 50, n = 1) => ({
  data: { stixCyberObservables: listOf([{ id: id(n), x_opencti_score: score, reports: total(reports), indicators: { edges: [], ...total(indicators) } }]), indicators: listOf([]) },
})
export const nothing = { data: { stixCyberObservables: listOf([]), indicators: listOf([]) } }
/** An error, as GraphQL has it: with status 200. */
export const refusal = (code: string, status = 200): Reply => json({ data: null, errors: [{ message: "Text of the other side", extensions: { code } }] }, status)

export interface Asked {
  query: string
  variables: { types?: string[]; value?: { filters: { key: string[]; values: string[] }[] }; pattern?: { filters: { key: string[]; values: string[] }[] } }
}
/** The parts of a server that a test can change. */
export function openctiServer(server: StandIn) {
  const it = {
    version: VERSION as unknown,
    me: { capabilities: [{ name: "KNOWLEDGE" }], api_tokens: [] } as unknown,
    /** To a question about a value. The test of the connection asks about "none". */
    known: json(entry(3, 2, 75)) as Reply,
    /** Answers before all of these. */
    first: null as Reply | null,
    asked: () => server.seen.map((r) => JSON.parse(r.body) as Asked),
    /** The values that were asked about, in order. */
    values: () => it.asked().flatMap((a) => a.variables.value?.filters[0].values ?? []).filter((v) => v !== "none"),
    received: () => server.seen.map((r) => `${r.url}\n${JSON.stringify(r.headers)}\n${r.body}`).join("\n"),
  }
  server.reply = (req: http.IncomingMessage, res, body = "") => {
    if (it.first) return it.first(req, res, body)
    const { query, variables } = JSON.parse(body) as Asked
    if (query.includes("about {")) return json({ data: { about: { version: it.version } } })(req, res)
    if (query.includes("me {")) return json({ data: { me: it.me } })(req, res)
    if (variables.value?.filters[0].values[0] === "none") return json(nothing)(req, res)
    it.known(req, res, body)
  }
  return it
}

/** Lists that are in order, and a server that was tested unless `token` is null or `tested` false. */
export async function withOpencti({ events, env = {}, lists = {}, purge = "ips:\n  - 203.0.113.190\n", token = TOKEN as string | null, address = SERVER, tested = true }: {
  events?: GideonEvent[]; env?: Record<string, string>; lists?: Partial<typeof LISTS>; purge?: string; token?: string | null; address?: string; tested?: boolean
} = {}) {
  const server = await standIn()
  const cti = openctiServer(server)
  const root = path.join(process.cwd(), ".tmp")
  fs.mkdirSync(root, { recursive: true })
  const own: Own = await setup({ events, root, env: { DASHBOARD_OWNER_IDENTIFIERS: pub(191), DASHBOARD_DEV_OPENCTI_URL: server.url, DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED: "true", ...env } })
  const file = (name: string) => path.join(own.dir, name)
  const saveLists = (l: Partial<typeof LISTS>) => fs.writeFileSync(file("owner-identifiers.json"), JSON.stringify({ ...LISTS, ...l }))
  saveLists(lists)
  fs.writeFileSync(file("own.purge.yaml"), purge)
  for (const k of ["__openctiKnown", "__openctiRequests", "__otxCounts", "__otxRequests"]) Reflect.deleteProperty(globalThis, k)
  const client = await import("@/lib/server/opencti/client")
  const known = await import("@/lib/server/opencti/known")
  const store = await import("@/lib/server/opencti/store")
  if (token !== null) {
    client.setServer(token, address)
    // As after a test, without the requests of one.
    const settings = store.readSettings()!
    if (tested) store.writeSettings({ ...settings, paused: null, version: VERSION })
  }
  return {
    own, server, cti, client, known, store, file, saveLists,
    config: () => own.get<import("@/lib/opencti").OpenctiStatus>("/api/config/opencti"),
    close: async () => {
      if (fs.existsSync(own.dir)) known.forgetKnown()
      own.cleanup()
      await server.close()
    },
  }
}
export type WithOpencti = Awaited<ReturnType<typeof withOpencti>>
