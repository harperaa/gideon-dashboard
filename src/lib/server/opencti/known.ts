// What OpenCTI has about source addresses and captured files: what is asked and kept, by the queue
// and the cache of ../lookups. It is for people to look at, and changes nothing else. No text of
// OpenCTI's is kept: only numbers, and the ID of an entry.
import net from "node:net"
import { artifactOf } from "@/lib/artifacts"
import type { Known, KnownByValue } from "@/lib/opencti"
import type { GideonEvent } from "@/lib/types"
import { derivedFromEvents, loadEvents } from "../events"
import { LOKI_URL } from "../loki"
import { FRESH_MS, isDemo, lookupsOf } from "../lookups"
import type { Own } from "../purge-stores"
import { isOperators, ownEvents } from "../share/own-events"
import { slices } from "../slices"
import { gate, isEntryId, lookupValue, nodes } from "./client"
import { knownFile } from "./store"

export interface Entry {
  /** When OpenCTI answered. */
  at: number
  /** Null: the answer had nothing valid in it. */
  known: boolean | null
  reports: number | null
  indicators: number | null
  score: number | null
  id: string | null
}

const MAX_COUNT = 1_000_000_000
const READ_PART = 100
const isNumber = (v: unknown, max: number): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max
const isEntry = (v: unknown): v is Entry => {
  const e = v as Entry | null
  return (
    Number.isFinite(e?.at) && (e!.known === null || typeof e!.known === "boolean") && [e!.reports, e!.indicators].every((n) => n === null || isNumber(n, MAX_COUNT)) &&
    (e!.score === null || isNumber(e!.score, 100)) && (e!.id === null || isEntryId(e!.id))
  )
}

const lookups = lookupsOf<Entry>({
  name: "opencti",
  key: "__openctiKnown",
  file: knownFile,
  field: "values",
  isEntry,
  isKnown: (e) => e.known !== null,
  gate: () => {
    const { paused, ...rest } = gate()
    return { ...rest, paused: paused !== null }
  },
  lookup: async (value) => {
    if (net.isIP(value)) return lookupValue(value)
    // The file can have become the operator's since it was put in the queue.
    const { files, stamp } = await othersFiles()
    return files.has(value) ? lookupValue(value, stamp) : { kind: "refused" }
  },
  entryOf: (_, body, at) => entryOf(body, at),
  texts: () => [],
  // A server that is gone for good is asked less and less.
  maxPauseMs: 24 * 60 * 60_000,
})

// ---- Reading ----

function view(e: Entry | undefined, due: boolean): Known {
  if (!e) return { known: null }
  const { at, known, reports, indicators, score, id } = e
  return { known, at, ...(known !== null && due && { old: true }), ...(known && { reports, indicators, score, ...(id && { id }) }) }
}

interface OthersFiles {
  events: GideonEvent[]
  /** Of the lists that this was worked out with: see Gate. */
  stamp: string
  files: Promise<Set<string>>
}
/** Where this is kept with the events, to go when they go. */
const OTHERS = "opencti-files"
/**
 * The hashes of files that only others left. One that the operator uploaded, or that an address left
 * which is listed or did something of the operator's, is the operator's too, and isn't asked about.
 * That takes the whole log, so with Loki there are none.
 */
async function othersFiles(): Promise<{ files: Set<string>; stamp: string }> {
  for (;;) {
    const { stamp, pass, problems } = gate()
    if (LOKI_URL || problems.length) return { files: new Set(), stamp }
    const { events } = await loadEvents()
    let last = derivedFromEvents.get(OTHERS) as OthersFiles | undefined
    if (last?.events !== events || last.stamp !== stamp) derivedFromEvents.set(OTHERS, (last = { events, stamp, files: sortFiles(events, pass) }))
    try {
      const files = await last.files
      // The lists can have changed while it went over the log.
      if (gate().stamp === stamp) return { files, stamp }
    } catch (e) {
      if (derivedFromEvents.get(OTHERS) === last) derivedFromEvents.delete(OTHERS)
      throw e
    }
  }
}
async function sortFiles(events: GideonEvent[], pass: (value: string) => string | null): Promise<Set<string>> {
  const isOwn = await ownEvents()
  const slice = slices()
  const sources = new Map<string, string[]>()
  const mine = new Set<string>()
  const spelled = new Map<string, string | null>()
  /** The same address however it is written, or null when it isn't one that may be sent. */
  const ipOf = ({ SourceIp: raw }: GideonEvent) => {
    if (typeof raw !== "string") return null
    if (!spelled.has(raw)) spelled.set(raw, pass(raw))
    return spelled.get(raw)!
  }
  for (const e of events) {
    if (slice.isOver()) await slice.next()
    const file = artifactOf(e)
    if (!file) continue
    const sha = file.sha256.toLowerCase()
    const ip = ipOf(e)
    if (ip === null || isOperators(file) || isOwn(e)) mine.add(sha)
    else if (!sources.get(sha)?.push(ip)) sources.set(sha, [ip])
  }
  const left = new Set([...sources.values()].flat())
  const own = new Set<string>()
  for (const e of events) {
    if (slice.isOver()) await slice.next()
    const ip = ipOf(e)
    if (ip !== null && left.has(ip) && !own.has(ip) && isOwn(e)) own.add(ip)
  }
  return new Set([...sources].filter(([sha, ips]) => !mine.has(sha) && !ips.some((ip) => own.has(ip))).map(([sha]) => sha))
}

/**
 * For what a page shows: addresses, which have to come from the log and never from a request, and
 * hashes, of which only those in the log count. What isn't known is looked up later, but not in the demo.
 */
export const knownOf = ({ ips = [], hashes = [] }: { ips?: string[]; hashes?: string[] }): Promise<KnownByValue | undefined> =>
  lookups.orNothing(async () => {
    if (!gate().set || (await isDemo())) return undefined
    const files = hashes.length ? (await othersFiles()).files : new Set<string>()
    return lookups.read([...ips, ...hashes.filter((h) => files.has(h.toLowerCase()))], true, view)
  })

/** What is known by now, without looking anything up, for any value. */
export const knownNow = (values: string[]) => lookups.orNothing(async () => lookups.read(values, false, view))

/**
 * Those of these that OpenCTI gave a valid answer about in the last day. `enqueue`: look up the
 * others, unless a file among them is the operator's. For sharing without an OTX key.
 */
export async function askedAbout(values: string[], enqueue: boolean): Promise<{ asked: Set<string>; waiting: number }> {
  // The last ones first: what is read later goes before it in the queue.
  for (let end = values.length; end > 0; end -= READ_PART) {
    if (!lookups.read(values.slice(Math.max(0, end - READ_PART), end), enqueue, () => null)) return { asked: new Set(), waiting: 0 }
    if (enqueue) await new Promise((next) => setImmediate(next))
  }
  const now = Date.now()
  const isFresh = (e: Entry | undefined) => !!e && e.known !== null && now - e.at < FRESH_MS
  return { asked: new Set(values.filter((v) => isFresh(lookups.entryFor(v)))), waiting: values.filter(lookups.isWaiting).length }
}

export const { status: queueStatus, forget: forgetKnown, resume: resumeKnown } = lookups

/** What a purge is about, and every file that is the operator's: its hash doesn't say so by itself. */
export async function purgeKnown(own: Own) {
  const { files } = await othersFiles().catch(() => ({ files: new Set() })) // then all of them go: they can be looked up again
  await lookups.purge(own, (value) => !net.isIP(value) && !files.has(value))
}

// ---- Answers ----

const countOf = (list: unknown): number | null => {
  const n = (list as { pageInfo?: { globalCount?: unknown } | null } | null)?.pageInfo?.globalCount
  return isNumber(n, MAX_COUNT) ? n : null
}
/** The largest, or null when one of them isn't known. */
const most = (all: (number | null)[]) => (all.includes(null) ? null : Math.max(0, ...(all as number[])))

/** Reads an answer that can have anything in it. Only two valid lists without an entry mean "not known". */
export function entryOf(body: Record<string, unknown> | null, at: number): Entry {
  const none = { at, known: null, reports: null, indicators: null, score: null, id: null }
  const found = nodes(body?.stixCyberObservables)
  const patterns = nodes(body?.indicators)
  if (!found || !patterns) return none
  const all = [...found, ...patterns]
  if (!all.length) return { ...none, known: false }
  const scores = all.map((n) => n.x_opencti_score).filter((s) => isNumber(s, 100))
  // An indicator of just this value that isn't linked with it comes on top.
  const linked = new Set(found.flatMap((n) => nodes(n.indicators)?.map((i) => i.id) ?? []))
  const count = most(found.map((n) => countOf(n.indicators)))
  return {
    at,
    known: true,
    reports: most(all.map((n) => countOf(n.reports))),
    indicators: count === null ? null : count + patterns.filter((p) => !linked.has(p.id)).length,
    score: scores.length ? Math.max(...scores) : null,
    id: all.map((n) => n.id).find(isEntryId) ?? null,
  }
}
