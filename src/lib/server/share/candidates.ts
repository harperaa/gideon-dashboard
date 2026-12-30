// What may be shared: source addresses that ran a command or left a file, and the hashes of such
// files. A visit or a login attempt says too little, and neither notes nor what a model thinks
// of something are evidence. Everything here is worked out again when a share is confirmed.
import net from "node:net"
import { ENRICHMENT_MSG, enrichmentOf, isAnnotation } from "@/lib/analysis"
import { artifactOf, type Artifact } from "@/lib/artifacts"
import { buildMatcher, loadPurgeList, PurgeFileError } from "@/lib/purge/core"
import { IP_DAYS, MIN_AGE_HOURS, type LeftOut, type ShareRow } from "@/lib/share"
import { baseProtocol, loggedStage } from "@/lib/threads/stages"
import type { GideonEvent } from "@/lib/types"
import { loadEvents } from "../events"
import { LOKI_URL } from "../loki"
import type { Gate } from "../otx/client"
import { checkedFlags } from "../otx/counts"
import { gideonEnv } from "../paths"
import { slices } from "../slices"
import { itemKey, sharedValues, today } from "./ledger"
import { isScanner } from "./scanners"

const DAY = 24 * 60 * 60_000
const MIN_AGE_MS = MIN_AGE_HOURS * 60 * 60_000
/** A file that more than this many left isn't offered: the record couldn't keep all of them, and one may be listed later. */
const MAX_FROM = 100
/** A clock that was reset says anything. Without a limit, one event of 1970 would make all of its kind old enough. */
const MAX_AGE_MS = 365 * DAY
const isPlausible = (at: number, now: number) => at <= now && now - at < MAX_AGE_MS

/** Files that a client left on purpose. The body of any web request is captured too (http_body), and says nothing. */
const wasDropped = ({ source }: Artifact) => /upload$|^inline_payload$/i.test(source) && !isOperators({ source })
/** Whether that says something about the address too. Sending a form with a file in it is part of ordinary use of a website. */
const isHostile = (file: Artifact) => wasDropped(file) && !/^http_upload$/i.test(file.source)
export const isOperators = ({ source }: Pick<Artifact, "source">) => /operator/i.test(source)
const EMPTY_FILE = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

/** A command in a shell. Those of other protocols are part of any visit, or can't be told from noise. */
function ranCommand(e: GideonEvent): boolean {
  if (typeof e.Command !== "string" || !e.Command.trim() || !["SSH", "TELNET"].includes(baseProtocol(e))) return false
  // What was typed at a login can be logged as a command too.
  const stage = loggedStage(e)
  return stage === undefined || ["execute", "enumerate", "download", "upload"].includes(stage)
}

interface Seen {
  first: number
  last: number
}
function see(all: Map<string, Seen>, key: string, at: number) {
  const s = all.get(key)
  if (!s) all.set(key, { first: at, last: at })
  else Object.assign(s, { first: Math.min(s.first, at), last: Math.max(s.last, at) })
}

/** Tells the events that a purge would delete: those of the operator's own tests. */
export async function ownEvents(): Promise<(e: GideonEvent) => boolean> {
  try {
    const matcher = buildMatcher((await loadPurgeList(gideonEnv("PURGE_FILE"))).ids)
    return (e) => matcher.identify({ ...e }).length > 0
  } catch (e) {
    if (e instanceof PurgeFileError && (e.code === "unset" || e.code === "no_identifiers")) return () => false
    throw e
  }
}

export interface Candidates {
  /** Everything that may be shared, the latest first. */
  rows: ShareRow[]
  /** By hash: the addresses that left the file. They are for the record only. */
  from: Map<string, string[]>
  left: Partial<Record<LeftOut, number>>
  /** Addresses and hashes that are being looked up. */
  lookups: number
  noLog: boolean
}

/**
 * `enqueue`: look up at OTX what it wasn't asked about in the last day. Throws LedgerError. The
 * caller has a gate without problems: with one, `pass` refuses everything.
 */
export async function candidates({ pass }: Gate, enqueue: boolean, now = Date.now()): Promise<Candidates> {
  const isOwn = await ownEvents()
  const { events, source } = LOKI_URL ? { events: [], source: "loki" } : await loadEvents()
  if (source !== "log") return { rows: [], from: new Map(), left: {}, lookups: 0, noLog: true }

  const ips = new Map<string, Seen>()
  const captures = new Map<string, { e: GideonEvent; file: Artifact; ip: string; at: number }[]>()
  const spelled = new Map<string, string>()
  const passed = new Set<string>()
  /** The same address however it is written. One that may not go out stays as it is. */
  const ipOf = (e: GideonEvent) => {
    const raw = typeof e.SourceIp === "string" ? e.SourceIp : ""
    if (!spelled.has(raw)) {
      const ip = raw && pass(raw)
      if (ip) passed.add(ip)
      spelled.set(raw, ip || raw)
    }
    return spelled.get(raw)!
  }
  const slice = slices()
  // Not for a share that is confirmed: from the log to the request nothing may come in between, such as a purge.
  const isOver = () => enqueue && slice.isOver()
  for (const e of events) {
    if (isOver()) await slice.next()
    if (isAnnotation(e)) continue
    const at = Date.parse(e.DateTime) // without a valid time, it still says whose file it is
    const ip = ipOf(e)
    const file = artifactOf(e)
    if (file) {
      const sha = file.sha256.toLowerCase()
      const capture = { e, file, ip, at }
      if (!captures.get(sha)?.push(capture)) captures.set(sha, [capture])
    }
    if (ip && isPlausible(at, now) && (ranCommand(e) || (file && isHostile(file)))) see(ips, ip, at)
  }

  // Of all that these addresses did, and not only of the evidence.
  const mine = new Set<string>()
  const scanners = new Set<string>()
  const sources = new Set([...ips.keys(), ...[...captures.values()].flat().map((c) => c.ip)])
  for (const ip of sources) if (net.isIP(ip) === 0 || !passed.has(ip)) mine.add(ip)
  for (const e of events) {
    if (isOver()) await slice.next()
    const ip = ipOf(e)
    if (!sources.has(ip) || mine.has(ip)) continue
    if (isOwn(e)) mine.add(ip)
    else if (e.Msg === ENRICHMENT_MSG && !scanners.has(ip) && isScanner(ip, enrichmentOf(e))) scanners.add(ip)
  }
  for (const ip of sources) if (!mine.has(ip) && isScanner(ip, null)) scanners.add(ip)

  const left: Candidates["left"] = {}
  const leave = (why: LeftOut) => void (left[why] = (left[why] ?? 0) + 1)
  const known = sharedValues()
  /** What only OTX can still have something against. */
  const open: (ShareRow & { last: number })[] = []
  const from: Candidates["from"] = new Map()

  // Files.
  for (const [sha, all] of captures) {
    if (isOver()) await slice.next()
    const dropped = all.filter(({ file }) => wasDropped(file))
    if (!dropped.length) continue
    const others = dropped.filter(({ ip }) => !scanners.has(ip)).map((c) => c.at)
    const hostile = others.filter((at) => isPlausible(at, now)).sort((a, b) => a - b)
    const sources = [...new Set(all.map((c) => c.ip))]
    const shared = known.get(itemKey({ type: "sha256", value: sha }))
    // One capture of the operator's is enough to make it a file of the operator's.
    if (pass(sha) !== sha || all.some(({ e, file, ip }) => !ip || mine.has(ip) || isOperators(file) || isOwn(e))) leave("listed")
    else if (!others.length) leave("scanner")
    else if (sources.length > MAX_FROM) leave("common")
    else if (sha === EMPTY_FILE || all.some(({ file }) => file.truncated === true || file.size === 0)) leave("incomplete")
    else if (!hostile.length) leave("old")
    else if (now - hostile[0] < MIN_AGE_MS) leave("recent")
    else if (shared) leave(shared)
    else {
      open.push({ type: "sha256", value: sha, last: hostile.at(-1)! })
      from.set(sha, sources)
    }
  }

  // Addresses.
  const until = today(now + IP_DAYS * DAY)
  for (const [ip, { first, last }] of ips) {
    const shared = known.get(itemKey({ type: "ip", value: ip }))
    if (mine.has(ip)) leave("listed")
    else if (scanners.has(ip)) leave("scanner")
    else if (now - first < MIN_AGE_MS) leave("recent")
    else if (now - last > IP_DAYS * DAY) leave("old")
    else if (shared) leave(shared)
    else open.push({ type: "ip", value: ip, until, last })
  }

  // Only now, so that nothing is looked up that can't be shared anyway.
  open.sort((a, b) => b.last - a.last)
  const { flags, waiting } = await checkedFlags(open.map((o) => o.value), enqueue)
  const rows: ShareRow[] = []
  for (const { type, value, until: end } of open) {
    const flag = flags.get(value) ?? "unchecked"
    if (flag === "clear") rows.push({ type, value, ...(end && { until: end }) })
    else leave(flag)
  }
  return { rows, from, left, lookups: waiting, noLog: false }
}
