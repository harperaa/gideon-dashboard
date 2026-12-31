// What may be sent to another service: the one check for OTX and OpenCTI. Each of their clients
// calls `pass` right before a request with a value is sent. A value of the operator, or one that
// might be, never gets out, and nothing does while the lists are not in order.
import { createHash } from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import type { BrokenEntries, ListProblem } from "@/lib/list-problems"
import { DEFAULT_IPS, isIp, isIpOrRange, LIST_FILE } from "@/lib/purge/core"
import { hasHidden, lettersOf } from "@/lib/purge/hidden-chars"
import { listSources, maskOut, type ListSources } from "./always-mask"
import { looksBroken } from "./otx/broken-address"
import { mentionedIn, namedWhole, plainAddress, readings } from "./otx/mentions"
import { publicIp } from "./otx/public-ip"
import { gideonEnv } from "./paths"
import { inDataDir, readFile } from "./private-file"

const SOURCES = ["env", "file", "purge"] as const
/** Sources of the masking list that were there once. One that is gone since is a loss, not an empty list. */
export type SeenLists = Record<(typeof SOURCES)[number], boolean>
export const NONE_SEEN: SeenLists = { env: false, file: false, purge: false }
export const isSeen = (v: unknown): v is SeenLists => SOURCES.every((k) => typeof (v as Partial<SeenLists> | null | undefined)?.[k] === "boolean")
/** What was seen, with what is there now; null when that is nothing new. */
export function seenNow(seen: SeenLists, { there }: ListSources): SeenLists | null {
  return SOURCES.some((k) => there[k] && !seen[k]) ? { env: there.env || seen.env, file: there.file || seen.file, purge: there.purge || seen.purge } : null
}

interface Mentions {
  /** Changes with the texts. */
  stamp: string
  has: (ip: string) => boolean
}
/** Reading the texts takes a moment, and they are the same most of the time. */
function remembered() {
  let last: Mentions | undefined
  return (stamp: string, texts: () => string[], min?: Parameters<typeof mentionedIn>[1]) => (last = last?.stamp === stamp ? last : { stamp, has: mentionedIn(texts(), min) })
}
const mentionedByOwn = remembered()
const mentionedByList = remembered()

/** The URLs in the dashboard's own settings, as text: models, notification channels and OpenCTI. Throws when they can't be read. */
function ownUrls(): string {
  const read = (name: string) => JSON.parse(readFile(inDataDir(name)) ?? "null") as Record<string, unknown> | null
  // Not the rules: those name attackers.
  const { channels = null } = read("alerts.json") ?? {}
  const { address = "" } = read("opencti.json") ?? {}
  return `${readFile(inDataDir("llm.json")) ?? ""}\n${JSON.stringify(channels)}\n${String(address)}`
}

/** This machine's addresses, and those in its environment and in the dashboard's own settings. */
function ownAddresses(): Mentions {
  const interfaces = Object.values(os.networkInterfaces()).flatMap((list) => list?.map((a) => a.address) ?? [])
  const texts = [...interfaces, ...Object.values(process.env).map(String), ownUrls()]
  // A setting such as 0.0.0.0/0 is no range of the owner's.
  return mentionedByOwn(createHash("sha256").update(texts.join("\n")).digest("hex"), () => texts, { ipv4: 16, ipv6: 32 })
}

/** Whether a listed value has something to do with this one. Too much is harmless here, too little isn't. */
export function isListed(value: string, list: ListSources): boolean {
  if (net.isIP(value)) {
    if (list.addresses.has(value)) return true
    const entries = () => [...DEFAULT_IPS, ...[list.env, list.file, list.purge].flatMap((l) => Object.values(l).flat().map(String))]
    if (mentionedByList(list.stamp, entries).has(value)) return true
  }
  // For names and what else is listed. It leaves alone what looks like a hash, so more follows.
  if (maskOut(value) !== value) return true
  const { texts, names, whole } = textsOf(list)
  const v = value.toLowerCase()
  if (texts.some((t) => v.includes(t.trim()) || t.includes(v)) || names.some((n) => n.includes(v))) return true
  return !net.isIP(value) && whole.some((t) => t.includes(v) || (/^[0-9a-f]{8,}$/.test(t) && v.includes(t)))
}

interface Texts {
  stamp: string
  /** What is a part of a value, or has one in it, in small letters. */
  texts: string[]
  /** What can have a value in it. */
  names: string[]
  /** Both without separators, for a hash in groups, such as ab:cd:ef or 0xab, 0xcd, or a longer part of one. */
  whole: string[]
}
/** The letters and digits alone, without what says that they are hexadecimal. */
export const joinedOf = (text: string) => text.replace(/0x|\\x/g, " ").replace(/[^\p{L}\p{N}]+/gu, "")
let lastTexts: Texts | undefined
/** All that is listed besides addresses. Read once for each state of the lists: thousands of values can be compared in a row. */
export function textsOf(list: ListSources): Texts {
  if (lastTexts?.stamp === list.stamp) return lastTexts
  // With different characters that don't show, only the letters and digits alone are sure to have
  // the value. An entry of nothing but those has an empty reading, which is in every value.
  const read = (entries: string[]) => entries.flatMap((e) => [...readings(e), ...(hasHidden(e) ? lettersOf(e, false).split("\n") : [])]).filter((text) => text.trim()).map((text) => text.toLowerCase())
  const texts = read([...list.purge.strings, ...list.purge.userAgents])
  const names = read([list.env, list.file].flatMap((l) => [...l.hostnames, ...l.usernames]).concat(list.purge.usernames))
  const whole = [...texts, ...names].map(joinedOf)
  return (lastTexts = { stamp: list.stamp, texts, names, whole })
}

/** Entries in the environment are told apart by their form alone, so one with a mistake in it passes for a name. */
function hasBrokenEntry(): boolean {
  return envEntries().some((entry) => {
    if (isIpOrRange(entry)) return false // ./always-mask checks these
    // Digits and dots alone, or hexadecimal with colons, are meant as an address.
    if (looksBroken(entry) || /^[\d/]*\.[\d./]*$/.test(entry) || /^[\da-f:./%]*:[\da-f:./%]*$/i.test(entry)) return true
    return !/^[\p{L}\p{M}\p{N}_.@\\+$-]+$/u.test(entry)
  })
}
const envEntries = () => (process.env.DASHBOARD_OWNER_IDENTIFIERS ?? "").split(",").map((s) => s.trim()).filter(Boolean)

/**
 * How many entries look like a mistyped address, by source. Those among the addresses can't: a file
 * with a wrong one there isn't used at all. One that only writes a listed address in another way
 * isn't mistyped. In the environment it counts all the same, for there it stops everything (see
 * `hasBrokenEntry`), and the card has to say why. This is for the card alone: `pass` doesn't use it.
 */
export function brokenEntries(): BrokenEntries {
  const { env, file, purge } = listSources()
  // Each is masked as an address, whichever of these it is on. A range isn't the address itself.
  const listed = new Set([env, file].flatMap((l) => [...l.ips, ...l.maskOnlyIps, ...l.hostnames]).concat(purge.ips, purge.strings).flatMap((e) => plainAddress(e.trim()) ?? []))
  const isListedToo = (entry: string) => {
    const named = namedWhole(entry)
    return named.length > 0 && named.every((ip) => listed.has(ip))
  }
  const count = (entries: string[]) => entries.filter((e) => looksBroken(e) && !isListedToo(e)).length
  return { env: envEntries().filter(looksBroken).length, file: count([...file.hostnames, ...file.usernames]), purge: count([...purge.usernames, ...purge.strings]) }
}

/** The masking list has to be in order, with the sensor's own addresses on it. */
function listProblems(list: ListSources, seen: SeenLists | undefined, examples: boolean): ListProblem[] {
  const out: ListProblem[] = []
  if (list.problems.file) out.push("file_bad")
  if (list.problems.purge) out.push("purge_bad")
  if (list.env.bad || hasBrokenEntry()) out.push("env_bad")
  if (seen?.env && !list.there.env) out.push("env_missing")
  if (seen?.file && !list.there.file) out.push("file_missing")
  // One that is set has to be there, whether it was before or not.
  if (!list.there.purge && (seen?.purge || gideonEnv("PURGE_FILE"))) out.push("purge_missing")
  if (![{ ...list.env, bad: [] }, list.file, list.purge].some((l) => Object.values(l).flat().length)) out.push("no_entries")
  // Named after the first service that needed it; it says something about the list, not about OTX.
  if (process.env.DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED !== "true") out.push("sensor_unconfirmed")
  const sensor = [...list.file.maskOnlyIps, ...[...list.file.hostnames, ...list.env.hostnames].filter(isIp)]
  if (!sensor.some((entry) => publicIp(entry.split("/")[0], examples))) out.push("sensor_unlisted")
  return out
}

/** `work`'s result, or the problem that it runs into. */
export function attempt<P, T>(problems: P[], problem: P, work: () => T): T | undefined {
  try {
    return work()
  } catch {
    problems.push(problem)
  }
}

/** Throws when there is such a file and it can't be read. */
function checkReadable(file: string) {
  try {
    const fd = fs.openSync(file, "r")
    try {
      fs.readSync(fd, Buffer.alloc(1))
    } finally {
      fs.closeSync(fd)
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e
  }
}

export interface OwnerCheck {
  problems: ListProblem[]
  list: ListSources | undefined
  /** Changes with the masking list and with this machine's own addresses. */
  stamp: string
  /**
   * The value as it may be sent, or null. Only a public IP address or a SHA-256 hash that is on
   * no list and isn't this machine's gets through. Always null while there are `problems`.
   */
  pass: (value: string) => string | null
}

/** The check as it is now. `examples`: two documentation ranges count as public, for a stand-in. */
export function ownerCheck(examples: boolean, seen?: SeenLists): OwnerCheck {
  const problems: ListProblem[] = []
  // Each time: ./always-mask doesn't read a file again that looks the same from outside.
  attempt(problems, "file_bad", () => checkReadable(inDataDir(LIST_FILE)))
  attempt(problems, "purge_bad", () => checkReadable(gideonEnv("PURGE_FILE") ?? ""))
  const list = attempt(problems, "file_bad", listSources)
  if (list) problems.push(...listProblems(list, seen, examples))
  const own = attempt(problems, "config_bad", ownAddresses)
  return {
    problems,
    list,
    stamp: `${list?.stamp}\n${own?.stamp}`,
    pass(value) {
      if (problems.length || !list || !own) return null
      const v = /^[0-9a-f]{64}$/i.test(value) ? value.toLowerCase() : publicIp(value, examples)
      return v === null || (net.isIP(v) && own.has(v)) || isListed(v, list) || (value !== v && isListed(value, list)) ? null : v
    },
  }
}
