// In how many OTX pulses the source addresses are: what is asked and kept, by the queue and the
// cache of ../lookups. The numbers are for people to look at, and change nothing else.
import net from "node:net"
import type { OtxStatus, Pulses, PulsesByIp } from "@/lib/otx"
import { clipText } from "@/lib/mask-ref"
import { formsForMasking, hasHidden } from "@/lib/purge/hidden-chars"
import { maskOut } from "../always-mask"
import { FRESH_MS, isDemo, lookupsOf } from "../lookups"
import type { Own } from "../purge-stores"
import { ownPulses, type OwnPulses } from "../share/ledger"
import { gate, hasKey, lookupFile, lookupIp, pageOf } from "./client"
import { hiddenInWord, readings } from "./mentions"
import { countsFile } from "./store"

/** So many addresses and hashes are looked up in what is known at a time, when there can be thousands. */
const READ_PART = 100
const MAX_NAMES = 10
const MAX_NAME_LENGTH = 120
/** For all names of an address, as they are in the file. With all entries that ../lookups keeps it has to stay below its limit for a file. */
const MAX_NAMES_BYTES = 2500
/** A longer name isn't looked at. It is far more than is shown, so that a value that begins there is recognised. */
const MAX_RAW_NAME = 2000
/** More than there can be. */
const MAX_COUNT = 1_000_000

export interface Entry {
  /** When OTX answered. */
  at: number
  /** Null: the answer had no valid count. */
  count: number | null
  names: string[]
  falsePositive: boolean
  whitelisted: boolean
  /** The answer had both lists that say so. */
  flagsKnown: boolean
  /** A pulse of ours may be among `count`: OTX didn't list them all. */
  atMost?: boolean
}

const isEntry = (v: unknown): v is Entry => {
  const e = v as Entry | null
  return (
    Number.isFinite(e?.at) && (e!.count === null || isCount(e!.count)) && Array.isArray(e!.names) && e!.names.every((n) => typeof n === "string") &&
    [e!.falsePositive, e!.whitelisted, e!.flagsKnown].every((b) => typeof b === "boolean")
  )
}

const lookups = lookupsOf<Entry>({
  name: "otx",
  key: "__otxCounts",
  file: countsFile,
  field: "ips",
  isEntry,
  isKnown: (e) => e.count !== null,
  gate,
  lookup: (value) => (net.isIP(value) ? lookupIp(value) : lookupFile(value)),
  entryOf: (value, body, at) => entryOf(body, at, ownPulses(value)),
  texts: (e) => e.names,
  maxRestMs: 2 * 60_000,
})

// ---- Reading ----

function view(e: Entry | undefined, due: boolean): Pulses {
  if (!e) return { count: null }
  return {
    count: e.count,
    at: e.at,
    ...(e.count !== null && due && { old: true }),
    ...(e.atMost && { atMost: true }),
    ...(e.falsePositive && { falsePositive: true }),
    ...(e.whitelisted && { whitelisted: true }),
  }
}

/** What is known of these addresses, with the page of each at OTX, or undefined while OTX is off. */
const read = (ips: string[], detail: boolean, enqueue: boolean): PulsesByIp | undefined =>
  lookups.read(ips, enqueue, (e, due, ip, now) => ({ ...view(e, due), ...(detail && { names: e?.names ?? [] }), page: pageOf(ip, now) }))

/**
 * For the addresses that a page shows, which have to come from the log: never from a request.
 * What isn't known is looked up later, but not when they are those of the demo.
 */
export const pulsesOf = (ips: string[], { detail = false } = {}) => lookups.orNothing(async () => ((await isDemo()) ? undefined : read(ips, detail, true)))

/** The same without looking anything up, for any address. */
export const knownPulses = (ips: string[], { detail = false } = {}) => lookups.orNothing(async () => read(ips, detail, false))

/**
 * Whether OTX has something against sharing these addresses and hashes, by its last valid answer.
 * One without an answer from the last 24 hours, or whose answer can't be read, is "unchecked", and
 * looked up with `enqueue`. `waiting`: how many of them are in the queue. This is the only place
 * that has a hash looked up at OTX.
 */
export async function checkedFlags(values: string[], enqueue: boolean): Promise<{ flags: Map<string, "clear" | "flagged" | "unchecked">; waiting: number }> {
  // A few at a time, and the last ones first: what is read later goes before it in the queue.
  for (let end = values.length; end > 0; end -= READ_PART) {
    // Without a key nothing counts, whatever is still there.
    if (!lookups.read(values.slice(Math.max(0, end - READ_PART), end), enqueue, () => true)) return { flags: new Map(), waiting: 0 }
    if (enqueue) await new Promise((next) => setImmediate(next)) // else it is for a share, which nothing may come in between of
  }
  const now = Date.now()
  const flag = (e: Entry | undefined) => {
    if (!e || now - e.at >= FRESH_MS) return "unchecked"
    if (e.falsePositive || e.whitelisted) return "flagged"
    return e.flagsKnown && e.count !== null ? "clear" : "unchecked"
  }
  return { flags: new Map(values.map((v) => [v, flag(lookups.entryFor(v))])), waiting: values.filter(lookups.isWaiting).length }
}

export const queueStatus = (): Pick<OtxStatus, "down" | "retryAt"> => lookups.status()
/** No hash stays, for nothing here says who left the file. */
export const purgeCounts = (own: Own) => lookups.purge(own, (value) => !net.isIP(value))
export const { forget: forgetCounts, resume: resumeCounts } = lookups

// ---- Answers ----

function isCount(v: unknown): v is number {
  return Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_COUNT
}
const asObject = (v: unknown) => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null)

/**
 * A name as it is kept, or "". Anyone can choose one, so it is looked at without the characters
 * that can't be seen, and before it is cut: neither the key nor a listed value may be in it.
 * With such a character inside a word it isn't kept at all. Nor is one that is too long, before
 * anything reads it: some of that takes the square of its length.
 */
function nameOf(name: unknown): string {
  if (typeof name !== "string" || name.length > MAX_RAW_NAME || hiddenInWord(name) || readings(name).some(hasKey)) return ""
  const forms = formsForMasking(name).map((f) => f.text)
  // The first form is the name without what can't be seen. Where all of it can be, a form only has other characters, such as "1" for a full-width one.
  const start = ((hasHidden(name) ? forms[0] : undefined) ?? name).slice(0, MAX_RAW_NAME)
  // In one form a listed value can have something in front of it that isn't there in another, such as the rest of a colour.
  return [name, start, ...forms].every((text) => maskOut(text) === text) ? clipText(start, MAX_NAME_LENGTH) : ""
}

/**
 * Reads an answer that can have anything in it. Only a valid number is a count; everything else is
 * unknown, and never 0. Our own pulses are left out of it.
 */
export function entryOf(body: Record<string, unknown> | null, at: number, own: OwnPulses = { ids: new Set(), holding: [], unsure: false }): Entry {
  const info = asObject(body?.pulse_info)
  const pulses = Array.isArray(info?.pulses) ? info.pulses : null
  // Fewer than are listed is no count.
  const total = isCount(info?.count) && pulses && pulses.length <= info.count ? info.count : null
  const idOf = (p: unknown) => asObject(p)?.id
  const listed = new Set(pulses?.map(idOf))
  const count = total === null ? null : Math.max(0, total - [...own.ids].filter((id) => listed.has(id)).length)
  const hidden = total !== null && pulses!.length < total && own.holding.some((id) => !listed.has(id))
  let room = MAX_NAMES_BYTES
  const names = (count === null ? [] : pulses!)
    .filter((p) => !own.ids.has(idOf(p) as string))
    .slice(0, MAX_NAMES)
    .map((p) => nameOf(asObject(p)?.name))
    .filter((name) => name.trim() && (room -= Buffer.byteLength(JSON.stringify(name)) + 1) >= 0)
  const validation = Array.isArray(body?.validation) ? body.validation.map((v) => asObject(v)?.source) : null
  const falsePositives = Array.isArray(body?.false_positive) ? body.false_positive : null
  return {
    at,
    count,
    ...(!!count && (hidden || own.unsure) && { atMost: true }),
    names,
    falsePositive: !!validation?.includes("false_positive") || !!falsePositives?.length,
    whitelisted: !!validation?.includes("whitelist"),
    flagsKnown: !!validation?.every((source) => typeof source === "string") && falsePositives !== null,
  }
}
