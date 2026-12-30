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
/** The token's user, and somebody else. */
export const US = id(900)
export const OTHER = id(901)
export const AMBER = "marking-definition--f88d31f6-486f-44da-b317-01333bde0b82"
export const RIGHTS = ["KNOWLEDGE", "KNOWLEDGE_KNUPDATE", "KNOWLEDGE_KNUPDATE_KNDELETE"].map((name) => ({ name }))
export const listOf = (nodes: unknown[]) => ({ edges: nodes.map((node) => ({ node })), pageInfo: { globalCount: nodes.length, hasNextPage: false } })
const total = (globalCount: number) => ({ pageInfo: { globalCount } })
/** An answer to a lookup: one entry with this many reports and indicators, or none. */
export const entry = (reports: number, indicators = 0, score: number | null = 50, n = 1) => ({
  data: { stixCyberObservables: listOf([{ id: id(n), x_opencti_score: score, reports: total(reports), indicators: { edges: [], ...total(indicators) } }]), indicators: listOf([]) },
})
export const nothing = { data: { stixCyberObservables: listOf([]), indicators: listOf([]) } }
/** An error, as GraphQL has it: with status 200. */
export const refusal = (code: string, status = 200): Reply => json({ data: null, errors: [{ message: "Text of the other side", extensions: { code } }] }, status)

interface Filters { filters: { key: string[]; values: string[]; operator?: string }[] }
export interface Asked {
  query: string
  variables: { types?: string[]; value?: Filters; pattern?: Filters; filters?: Filters; id?: string; input?: Record<string, unknown> | { key: string; value: string[] }[] }
}
export interface FakeIndicator {
  id: string
  pattern: string
  name: string
  description: string
  valid_until: string | null
  creators: { id: string }[]
  objectMarking: { standard_id: string }[]
  /** Reports, relations, labels and all else that is linked with it. */
  links: number
  created_at: string
}
/** What a request is for: the name of its query. */
export const nameOf = (query: string) => /^\s*(?:query|mutation) (\w+)/.exec(query)?.[1] ?? ""

/** The parts of a server that a test can change. Indicators and the trash are as OpenCTI's source has them. */
export function openctiServer(server: StandIn) {
  let ids = 1000
  const all = new Map<string, FakeIndicator>()
  const it = {
    version: VERSION as unknown,
    me: { capabilities: RIGHTS, api_tokens: [] } as Record<string, unknown>,
    /** To a question about a value. The test of the connection asks about "none". */
    known: json(entry(3, 2, 75)) as Reply,
    /** Answers before all of these. */
    first: null as Reply | null,
    /** Can answer before them, by the name of the query. */
    on: null as ((name: string, asked: Asked) => Reply | null | void) | null,
    all,
    trash: [] as { id: string; main_entity_id: string }[],
    hasTrash: true as unknown,
    markings: [AMBER],
    confidence: 80 as unknown,
    /** What the server puts in place of the date that an indicator is created with. */
    decay: null as string | null,
    asked: () => server.seen.map((r) => JSON.parse(r.body) as Asked),
    names: () => it.asked().map((a) => nameOf(a.query)),
    /** The values that were asked about, in order. */
    values: () => it.asked().flatMap((a) => a.variables.value?.filters[0].values ?? []).filter((v) => v !== "none"),
    /** The names of what was to be created, in order. */
    added: () => it.asked().filter((a) => nameOf(a.query) === "Share").map((a) => (a.variables.input as Record<string, unknown>).name as string),
    received: () => server.seen.map((r) => `${r.url}\n${JSON.stringify(r.headers)}\n${r.body}`).join("\n"),
    /** The indicators' names, sorted. */
    there: () => [...all.values()].map((i) => i.name).sort(),
    find: (name: string) => [...all.values()].find((i) => i.name === name)!,
    put(more: Partial<FakeIndicator> & Pick<FakeIndicator, "name" | "pattern">): FakeIndicator {
      const i = { id: id(++ids), description: "", valid_until: null, creators: [{ id: OTHER }], objectMarking: [], links: 0, created_at: new Date().toISOString(), ...more }
      all.set(i.id, i)
      return i
    },
    /** As `indicatorAdd`: what is there already gets the caller as one more creator. */
    add(input: Record<string, unknown>): FakeIndicator {
      const old = [...all.values()].find((i) => i.pattern === input.pattern)
      if (old) {
        if (!old.creators.some((c) => c.id === US)) old.creators.push({ id: US })
        return old
      }
      return it.put({
        name: String(input.name), pattern: String(input.pattern), description: String(input.description), creators: [{ id: US }], valid_until: it.decay ?? (input.valid_until as string | undefined) ?? null,
        objectMarking: (input.objectMarking as string[]).filter((m) => it.markings.includes(m)).map((standard_id) => ({ standard_id })),
      })
    },
  }
  const shown = ({ links, ...i }: FakeIndicator) => ({ ...i, numberOfConnectedElement: links + i.objectMarking.length })
  const data = (d: object) => json({ data: d })
  const answer = (name: string, { variables: v }: Asked, headers: http.IncomingHttpHeaders): Reply => {
    const has = (right: string) => (it.me.capabilities as { name: string }[]).some((c) => c.name === right || c.name === "BYPASS")
    switch (name) {
      case "Version":
        return data({ about: { version: it.version } })
      case "Me":
        return data({ me: it.me })
      case "Rights":
        return data({
          about: { version: it.version }, settings: { platform_trash_enabled: it.hasTrash },
          me: { id: US, capabilities: it.me.capabilities, allowed_marking: it.markings.map((standard_id) => ({ standard_id })), effective_confidence_level: it.confidence === null ? null : { max_confidence: it.confidence } },
        })
      case "Known":
        return v.value?.filters[0].values[0] === "none" ? json(nothing) : it.known
      case "Existing":
        return data({ indicators: listOf([...all.values()].filter((i) => i.pattern === v.pattern!.filters[0].values[0]).map((i) => ({ id: i.id }))) })
      case "Share": {
        const input = v.input as Record<string, unknown>
        if (!has("KNOWLEDGE_KNUPDATE")) return refusal("FORBIDDEN_ACCESS")
        if (headers["opencti-retry-number"] && (input.objectMarking as string[]).some((m) => !it.markings.includes(m))) return refusal("MISSING_REFERENCE_ERROR")
        return data({ indicatorAdd: shown(it.add(input)) })
      }
      case "Expire": {
        const i = all.get(v.id!)
        if (!i) return refusal("FUNCTIONAL_ERROR")
        i.valid_until = (v.input as { value: string[] }[])[0].value[0]
        return data({ indicatorFieldPatch: shown(i) })
      }
      case "One":
        return data({ indicator: all.has(v.id!) ? shown(all.get(v.id!)!) : null })
      case "Remove":
        if (!has("KNOWLEDGE_KNUPDATE_KNDELETE")) return refusal("FORBIDDEN_ACCESS")
        if (!all.delete(v.id!)) return refusal("ALREADY_DELETED_ERROR")
        if (it.hasTrash) it.trash.push({ id: id(++ids), main_entity_id: v.id! })
        return data({ indicatorDelete: v.id })
      case "Trash":
        return has("KNOWLEDGE_KNUPDATE_KNDELETE") ? data({ deleteOperations: listOf(it.trash) }) : refusal("FORBIDDEN_ACCESS")
      case "Empty": {
        const n = it.trash.findIndex((t) => t.id === v.id)
        if (n < 0) return refusal("RESOURCE_NOT_FOUND")
        it.trash.splice(n, 1)
        return data({ deleteOperationConfirm: v.id })
      }
      case "Created": {
        const [user, from, to] = v.filters!.filters.map((f) => f.values[0])
        return data({ indicators: listOf([...all.values()].filter((i) => i.creators.some((c) => c.id === user) && i.created_at > from && i.created_at < to).map(shown)) })
      }
      default:
        return json({}, 400)
    }
  }
  server.reply = (req: http.IncomingMessage, res, body = "") => {
    if (it.first) return it.first(req, res, body)
    const asked = JSON.parse(body) as Asked
    const name = nameOf(asked.query)
    ;(it.on?.(name, asked) || answer(name, asked, req.headers))(req, res, body)
  }
  return it
}
export type OpenctiServer = ReturnType<typeof openctiServer>

/** Stores a server and a token, as after a test, without the requests of one. */
export function putServer({ setServer }: Pick<typeof import("@/lib/server/opencti/client"), "setServer">, store: typeof import("@/lib/server/opencti/store"), {
  token = TOKEN, address = SERVER, sharing = { user: US, blocks: [], canDelete: true },
}: { token?: string; address?: string; sharing?: import("@/lib/server/opencti/store").Settings["sharing"] } = {}) {
  setServer(token, address)
  store.writeSettings({ ...store.readSettings()!, paused: null, version: VERSION, sharing })
}
/** They outlive the modules. */
export const forgetGlobals = () => {
  for (const k of ["__openctiKnown", "__openctiRequests", "__openctiSharing", "__otxCounts", "__otxRequests", "__sharing", "__sharePreviews", "__shareTurn", "__sharePurges"]) Reflect.deleteProperty(globalThis, k)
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
  forgetGlobals()
  const client = await import("@/lib/server/opencti/client")
  const known = await import("@/lib/server/opencti/known")
  const store = await import("@/lib/server/opencti/store")
  if (token !== null && tested) putServer(client, store, { token, address })
  else if (token !== null) client.setServer(token, address)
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
