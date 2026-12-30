import fs from "node:fs"
import { vi } from "vitest"
import type { SharedList, SharePreview, ShareRow } from "@/lib/share"
import type { GideonEvent } from "@/lib/types"
import { LISTS, pub, pulseServer, SENSOR, withOtx, type WithOtx } from "./otx-util"
import { ev, iso } from "./thread-events"

// A log with attackers whose addresses and files may be shared, and OTX's stand-in with pulses.

export const HOUR = 60 * 60_000
export const DAY = 24 * HOUR
export const hash = (c: string) => c.repeat(64)

/** A command that ran three days ago, unless `ago` says otherwise. */
export const ran = (ip: string, more: Partial<GideonEvent> = {}, ago = 3 * DAY) => ev({ DateTime: iso(Date.now() - ago), ID: `s-${ip}`, SourceIp: ip, User: "root", Command: "uname -a", ...more })
export const dropped = (ip: string, sha: string, file: object = {}, ago = 3 * DAY) =>
  ev({
    DateTime: iso(Date.now() - ago), ID: `s-${ip}`, SourceIp: ip, Msg: "Artifact captured",
    Artifact: { SHA256: sha, MD5: "c".repeat(32), Size: 12, MimeType: "text/plain", Source: "scp_upload", ...file },
  } as Partial<GideonEvent>)

export const CHOICE = { name: "Hostile activity indicators", tlp: "amber", public: false }

export type Listed = [what: string, change: { env?: string; lists?: Partial<typeof LISTS>; purge?: string }]
export const X = pub(50)
const purgeList = (key: string, value: string) => ({ purge: `ips:\n  - 203.0.113.190\n${key}:\n  - "${value}"\n` })
/** Every way in which the address X can be the operator's. */
export const LISTED: Listed[] = [
  ["in the environment", { env: X }],
  ["a range in the environment", { env: "203.0.113.48/29" }],
  ["an address", { lists: { ips: [X] } }],
  ["a range", { lists: { ips: ["203.0.113.48/29"] } }],
  ["mask-only", { lists: { maskOnlyIps: [SENSOR, X] } }],
  ["a mask-only range", { lists: { maskOnlyIps: [SENSOR, "203.0.113.48/29"] } }],
  ["an address under host names", { lists: { hostnames: [X] } }],
  ["a host name with the address in it", { lists: { hostnames: ["ip-203-0-113-50.example.net"] } }],
  ["a user name with the address in it", { lists: { usernames: ["user-203.0.113.50"] } }],
  ["a purged address", { purge: `ips:\n  - ${X}\n` }],
  ["a purged range", { purge: "ips:\n  - 203.0.113.48/29\n" }],
  ["a purge string", purgeList("strings", `from ${X} at night`)],
  ["a purged user agent", purgeList("userAgents", `probe/1.0 (${X})`)],
  ["a purged user name", purgeList("usernames", X)],
]
export const H = hash("d")
export const LISTED_HASHES: Listed[] = [
  ["a purge string", purgeList("strings", H)],
  ["a purge string in capitals", purgeList("strings", H.toUpperCase())],
  ["a purge string with more", purgeList("strings", `sha256:${H}`)],
  ["the start of it", purgeList("strings", H.slice(0, 20))],
]
/** Puts the lists as this says, and all else as it was. */
export function listIt(on: Pick<WithOtx, "saveLists" | "file">, { env = pub(191), lists = {}, purge = "ips:\n  - 203.0.113.190\n" }: Listed[1]) {
  vi.stubEnv("DASHBOARD_OWNER_IDENTIFIERS", env)
  on.saveLists(lists)
  fs.writeFileSync(on.file("own.purge.yaml"), purge)
}

const hashesOf =(events: GideonEvent[]) => events.flatMap((e) => (e as { Artifact?: { SHA256: string } }).Artifact?.SHA256.toLowerCase() ?? [])

export async function withShare({ clear = [pub(1), pub(2)], events = [ran(pub(1)), ran(pub(2)), dropped(pub(1), hash("a"))], clearHashes = hashesOf(events), ...options }: Parameters<typeof withOtx>[0] & {
  /** Addresses and hashes that OTX was asked about an hour ago, and has nothing against. */
  clear?: string[]
  clearHashes?: string[]
} = {}) {
  const on = await withOtx({ events, ...options })
  const server = pulseServer(on.otx)
  /** Besides the hashes. */
  const cache = (ips: Record<string, object>) => {
    fs.writeFileSync(on.file("otx-counts.json"), JSON.stringify({ version: 1, ips: { ...Object.fromEntries(clearHashes.map((h) => [h, entry()])), ...ips } }))
    Reflect.deleteProperty(globalThis, "__otxCounts")
  }
  const entry = (more: object = {}) => ({ at: Date.now() - HOUR, count: 0, names: [], falsePositive: false, whitelisted: false, flagsKnown: true, ...more })
  cache(Object.fromEntries(clear.map((ip) => [ip, entry()])))
  const post = <T = Record<string, unknown>>(body: object) => on.own.post<T & { error?: string }>("/api/share", body)
  const preview = async () => (await post<SharePreview>({ action: "preview" })).body
  const values = (rows: ShareRow[]) => rows.map((r) => r.value).sort()
  return {
    ...on, server, cache, entry, post, preview, values,
    confirm: (p: SharePreview, more: object = {}) => post<{ result?: string; bundle?: { objects: Record<string, unknown>[] } }>({ action: "confirm", token: p.token, selected: p.rows.map((_, i) => i), choice: CHOICE, to: "otx", ...more }),
    /** Shares all there is. */
    share: async () => {
      const p = await preview()
      return post({ action: "confirm", token: p.token, selected: p.rows.map((_, i) => i), choice: CHOICE, to: "otx" })
    },
    /** The dashboard starts again: only the files are left. */
    restart: () => {
      vi.resetModules()
      for (const k of ["__otxCounts", "__otxRequests", "__sharing", "__sharePreviews", "__shareTurn"]) Reflect.deleteProperty(globalThis, k)
    },
    /** As if everything had been shared so long ago. */
    age: (ms: number) => {
      const all = JSON.parse(on.own.read("shared.json")) as { shares: { at: number }[] }
      for (const s of all.shares) s.at -= ms
      fs.writeFileSync(on.file("shared.json"), JSON.stringify(all))
    },
    list: () => on.own.get<SharedList>("/api/share"),
    ledger: () => (JSON.parse(on.own.read("shared.json")) as { shares: import("@/lib/server/share/ledger").Share[] }).shares,
    audit: () => (fs.existsSync(on.file("audit.log")) ? on.own.read("audit.log").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>) : []),
  }
}
export type WithShare = Awaited<ReturnType<typeof withShare>>
