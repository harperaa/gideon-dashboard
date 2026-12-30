import fs from "node:fs"
import { expect, vi } from "vitest"
import type { PurgePreview, PurgeResult } from "@/lib/purge/kinds"
import type { OpenctiOutcome, OpenctiShared, ShareResult } from "@/lib/share"
import type { Settings } from "@/lib/server/opencti/store"
import type { OpenctiShare } from "@/lib/server/share/opencti-ledger"
import { forgetGlobals, openctiServer, putServer } from "./opencti-util"
import { KEY, standIn } from "./otx-util"
import { HOUR, withShare } from "./share-util"

// The log and OTX's stand-in of ./share-util, with a stand-in for OpenCTI beside it.

export const NONE: OpenctiShared = { shared: 0, existed: 0, failed: 0, unknown: 0, left: 0, undated: 0 }

/** `otx: false`: without an OTX key. `asked`: what OpenCTI was asked about an hour ago. */
export async function withBoth({ otx = true, asked = [], sharing, server: isSet = true, env, ...options }: Parameters<typeof withShare>[0] & {
  otx?: boolean; asked?: string[]; sharing?: Settings["sharing"]; server?: boolean
} = {}) {
  const other = await standIn()
  const cti = openctiServer(other)
  const on = await withShare({ ...options, key: otx ? KEY : null, env: { DASHBOARD_DEV_OPENCTI_URL: other.url, ...env } })
  const known = (values: string[], at = Date.now() - HOUR) => {
    const entry = { at, known: false, reports: null, indicators: null, score: null, id: null }
    fs.writeFileSync(on.file("opencti-known.json"), JSON.stringify({ version: 1, values: Object.fromEntries(values.map((v) => [v, entry])) }))
    Reflect.deleteProperty(globalThis, "__openctiKnown")
  }
  for (const k of ["__openctiKnown", "__openctiRequests", "__openctiSharing", "__sharePurges"]) Reflect.deleteProperty(globalThis, k)
  const load = async () => ({ client: await import("@/lib/server/opencti/client"), store: await import("@/lib/server/opencti/store") })
  const set = async (more: Parameters<typeof putServer>[2] = {}) => {
    const { client, store } = await load()
    putServer(client, store, more)
  }
  if (isSet) await set({ ...(sharing !== undefined && { sharing }) })
  known(asked)
  const { preview, confirm, post } = on
  return {
    ...on, cti, known, set, load,
    /** What OpenCTI's stand-in received. */
    seen: other.seen,
    /** Shares all that can be. */
    to: async (to: "otx" | "opencti" | "both", more: object = {}) => {
      const p = await preview()
      const selected = p.rows.flatMap((r, i) => (to === "both" || r.to.includes(to) ? [i] : []))
      const r = await confirm(p, { to, selected, ...more })
      return r.body as ShareResult
    },
    act: async (action: string, id: unknown, more: object = {}) => {
      const r = await post<{ outcome?: OpenctiOutcome }>({ service: "opencti", action, id, ...more })
      return r.body.outcome ?? r.status
    },
    record: () => (fs.existsSync(on.file("shared-opencti.json")) ? (JSON.parse(on.own.read("shared-opencti.json")) as { shares: OpenctiShare[] }).shares : []),
    shares: async () => (await on.list()).opencti.shares,
    /** As if all of it had been shared so long ago. */
    ageOpencti: (ms: number) => {
      const all = JSON.parse(on.own.read("shared-opencti.json")) as { shares: { at: number }[] }
      for (const s of all.shares) s.at -= ms
      fs.writeFileSync(on.file("shared-opencti.json"), JSON.stringify(all))
    },
    /** Purges all that the lists have now. */
    purge: async () => {
      const { body: p } = await on.own.post<PurgePreview>("/api/purge", { action: "preview" })
      const { status, body } = await on.own.post<PurgeResult>("/api/purge", { action: "confirm", previewToken: p.token, selected: p.rows.map((_, i) => i) })
      expect(status).toBe(200)
      fs.writeFileSync(on.file("purge-run.json"), JSON.stringify({ at: new Date().toISOString(), done: true })) // the host's part
      return { found: p.groups.reduce((n, g) => n + (g.n.shared ?? 0), 0), ...body }
    },
    /** The dashboard starts again: only the files are left. */
    restart: () => {
      vi.resetModules()
      forgetGlobals()
    },
    close: async () => {
      if (fs.existsSync(on.own.dir)) (await import("@/lib/server/opencti/known")).forgetKnown()
      await on.close()
      await other.close()
    },
  }
}
export type WithBoth = Awaited<ReturnType<typeof withBoth>>
