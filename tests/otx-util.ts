import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import { expect, vi } from "vitest"
import type { GideonEvent } from "@/lib/types"
import { setup, type Own } from "./always-mask-fixture"

// The dashboard on top of a local stand-in for OTX. Outside a production build the code talks
// to nothing else, and takes 203.0.113.0/24 and 2001:db8::/32 for public addresses.

export const KEY = "example-key-0123456789"
export const pub = (n: number) => `203.0.113.${n}`
/** The sensor's own address, which is only masked. */
export const SENSOR = pub(200)
export const LISTS = { version: 1, ips: [] as string[], maskOnlyIps: [SENSOR], hostnames: [] as string[], usernames: [] as string[] }

export interface Seen {
  method: string
  url: string
  headers: http.IncomingHttpHeaders
}
type Reply = (req: http.IncomingMessage, res: http.ServerResponse) => void

export const json = (body: unknown, status = 200, headers: http.OutgoingHttpHeaders = {}): Reply => (_, res) =>
  void res.writeHead(status, { "Content-Type": "application/json", ...headers }).end(typeof body === "string" ? body : JSON.stringify(body))
/** An answer about an address, as OTX gives it. */
export const pulses = (count: number, names = Array.from({ length: Math.min(count, 50) }, (_, i) => `Pulse ${i}`), more: object = {}) => ({
  pulse_info: { count, pulses: names.map((name, i) => ({ id: i.toString(16).padStart(24, "0"), name })), references: [], related: {} }, validation: [], false_positive: [], ...more,
})
/** An answer that begins and never ends. */
export const endless: Reply = (_, res) => {
  res.writeHead(200, { "Content-Type": "application/json" })
  res.write(" ")
  const drip = setInterval(() => res.write(" "), 50)
  res.on("close", () => clearInterval(drip))
}

export async function standIn() {
  const seen: Seen[] = []
  const it = {
    seen,
    url: "",
    reply: ((req, res) => json(req.url === "/api/v1/users/me" ? { username: "example-user", user_id: 1 } : pulses(3))(req, res)) as Reply,
    /** Addresses that were asked for, in order. */
    asked: () => seen.flatMap((r) => /^\/api\/v1\/indicators\/IPv[46]\/([^/]+)\/general$/.exec(r.url)?.[1] ?? []),
    close: async () => {
      const closed = new Promise((r) => server.close(r))
      server.closeAllConnections()
      await closed
    },
  }
  const server = http.createServer((req, res) => {
    seen.push({ method: req.method!, url: req.url!, headers: req.headers })
    it.reply(req, res)
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  it.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return it
}
export type StandIn = Awaited<ReturnType<typeof standIn>>

/** Lists that are in order, and a key unless `key` is null. */
export async function withOtx({ events, env = {}, lists = {}, purge = "ips:\n  - 203.0.113.190\n", key = KEY as string | null }: {
  events?: GideonEvent[]; env?: Record<string, string>; lists?: Partial<typeof LISTS>; purge?: string; key?: string | null
} = {}) {
  const otx = await standIn()
  const root = path.join(process.cwd(), ".tmp")
  fs.mkdirSync(root, { recursive: true })
  const own: Own = await setup({ events, root, env: { DASHBOARD_OWNER_IDENTIFIERS: pub(191), DASHBOARD_DEV_OTX_URL: otx.url, DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED: "true", ...env } })
  const file = (name: string) => path.join(own.dir, name)
  const saveLists = (l: Partial<typeof LISTS>) => fs.writeFileSync(file("owner-identifiers.json"), JSON.stringify({ ...LISTS, ...l }))
  saveLists(lists)
  fs.writeFileSync(file("own.purge.yaml"), purge)
  for (const k of ["__otxCounts", "__otxRequests"]) Reflect.deleteProperty(globalThis, k)
  const client = await import("@/lib/server/otx/client")
  const counts = await import("@/lib/server/otx/counts")
  if (key !== null) client.setKey(key)
  return {
    own, otx, client, counts, file, saveLists,
    config: () => own.get<import("@/lib/otx").OtxStatus>("/api/config/otx"),
    close: async () => {
      if (fs.existsSync(own.dir)) counts.forgetCounts()
      own.cleanup()
      await otx.close()
    },
  }
}
export type WithOtx = Awaited<ReturnType<typeof withOtx>>

const realTimeout = globalThis.setTimeout
export const pause = (ms: number) => new Promise((r) => realTimeout(r, ms))
/** Waits in real time, whatever the fake clock says. */
export async function until(done: () => boolean, what = "it to happen") {
  for (let i = 0; i < 500 && !done(); i++) await pause(5)
  expect(done(), `waited for ${what}`).toBe(true)
}
/** The clock of the queue. Sockets keep their own. */
export const fakeClock = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
