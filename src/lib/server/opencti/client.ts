// The only way to OpenCTI. The token and the requests are in this file, and every value that a
// request carries goes through `pass` (../owner-check) right before it is sent. Requests go to
// the configured server only, at an address that was checked: see ./address.
// tests/opencti-client.test.ts checks that nothing else in the code does this or reads the token.
import http from "node:http"
import https from "node:https"
import net from "node:net"
import { Readable } from "node:stream"
import type { TLSSocket } from "node:tls"
import { TESTED_FROM, type OpenctiProblem, type OpenctiResult } from "@/lib/opencti"
import { parseObject, readBounded } from "../analyst"
import { parseRetryAfter } from "../endpoint"
import { attempt, NONE_SEEN, ownerCheck, seenNow } from "../owner-check"
import { onStop } from "../shutdown"
import { resolveServer } from "./address"
import { deleteServer, readSettings, readToken, saveServer, writeSettings, type Settings } from "./store"

/** For the name, the connection and the certificate. A firewall that drops everything shows in nothing but this. */
const CONNECT_MS = 5_000
/** For all of it, with the time for reading the answer. No page waits for it. */
const TIMEOUT_MS = 15_000
const MAX_ANSWER_BYTES = 1024 * 1024
const MAX_WAIT_MS = 24 * 60 * 60_000

/**
 * Outside a production build, the stand-in on this machine that every request goes to, whatever
 * the configured server is. `next build` puts "production" in place of NODE_ENV, so a production
 * build doesn't even have the rest of this function in it.
 */
function standIn(): URL | null {
  if (process.env.NODE_ENV === "production") return null
  const url = process.env.DASHBOARD_DEV_OPENCTI_URL ?? ""
  return /^https?:\/\/127\.0\.0\.1:\d+(?:\/[\w/-]*)?$/.test(url) ? new URL(url) : null
}

// ---- What may be sent ----

export interface Gate {
  /** An address and a token are stored. */
  set: boolean
  /** Why nothing may be sent. */
  problems: OpenctiProblem[]
  paused: OpenctiResult | null
  /** Changes with the masking list and with this machine's own addresses. */
  stamp: string
  /** The value as it may be sent, or null: see ../owner-check. Always null while there are `problems`. */
  pass: (value: string) => string | null
  settings: Settings | null
}

export function gate(): Gate {
  const problems: OpenctiProblem[] = []
  const examples = standIn() !== null
  if (process.env.NODE_ENV !== "production" && !examples) problems.push("no_stand_in")
  const token = attempt(problems, "token_bad", readToken)
  const settings = token ? attempt(problems, "settings_bad", () => {
    const s = readSettings()
    if (!s) throw new Error("missing")
    return s
  }) : null
  const { list, stamp, ...check } = ownerCheck(examples, settings?.seen)
  problems.push(...check.problems)
  const seen = settings && list && seenNow(settings.seen, list)
  if (seen) attempt(problems, "settings_bad", () => writeSettings({ ...settings, seen }))
  return {
    set: token !== null,
    problems: [...new Set(problems)],
    paused: settings?.paused ?? null,
    stamp,
    pass: (value) => (problems.length ? null : check.pass(value)),
    settings: settings ?? null,
  }
}

// ---- Requests ----

const g = globalThis as unknown as { __openctiRequests?: { running: Set<AbortController>; down: OpenctiResult | null } }
const requests = (g.__openctiRequests ??= { running: new Set(), down: null })
/** Ends what is on its way. */
const stopRequests = () => requests.running.forEach((r) => r.abort())
onStop(stopRequests)

/** Why the last request got no answer, or null when it got one. */
export const downFor = () => requests.down

type Reply =
  | { kind: "answer"; status: number; body: Record<string, unknown> | null }
  | { kind: "limited"; retryAfterMs: number | null }
  /** `answered`: OpenCTI itself said that this request failed, so that the next one may well succeed. */
  | { kind: "unavailable"; answered: boolean; why: OpenctiResult }
  | { kind: "rejected"; why: OpenctiResult }
  | { kind: "off" }
  | { kind: "refused" }

/** What OpenCTI says with an answer that is no result: GraphQL has it in the body, whatever the status is. */
const REFUSALS: Record<string, OpenctiResult> = { AUTH_REQUIRED: "rejected", FORBIDDEN_ACCESS: "forbidden", IP_FORBIDDEN: "ip_forbidden" }
/** The query itself is wrong: another version of OpenCTI. */
const NOT_UNDERSTOOD = /^(?:GRAPHQL_|BAD_REQUEST|BAD_USER_INPUT|OPERATION_)/

/** Of an answer's errors only the codes are read. Their text can have the value in it. */
function errorCodes(body: Record<string, unknown> | null): string[] | null {
  if (!Array.isArray(body?.errors)) return null
  return body.errors.map((e: { extensions?: { code?: unknown } } | null) => String(e?.extensions?.code ?? ""))
}

/**
 * One request. `variables` is called when the connection's addresses are known and nothing more is
 * waited for, so what it lets through is what is sent; null sends nothing. No redirect is followed.
 */
async function send(query: string, variables: () => object | null): Promise<Reply> {
  const before = readSettings()
  const token = readToken()
  if (!before || !token || (process.env.NODE_ENV !== "production" && !standIn())) return { kind: "off" }
  const stop = new AbortController()
  let late: OpenctiResult | null = null
  const end = (why: OpenctiResult) => () => {
    late = why
    stop.abort()
  }
  const connecting = setTimeout(end("unreachable"), CONNECT_MS)
  const timer = setTimeout(end("unavailable"), TIMEOUT_MS)
  const aborted = new Promise<never>((_, reject) => stop.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }))
  aborted.catch(() => {})
  requests.running.add(stop)
  const isSame = () => readToken() === token && readSettings()?.address === before.address
  const unavailable = (why: OpenctiResult, answered = false): Reply => {
    requests.down = why
    return { kind: "unavailable", answered, why }
  }
  let socket: TLSSocket | undefined
  let connected = false
  try {
    const server = new URL(before.address)
    const to = standIn()
    const addresses = await Promise.race([resolveServer(server.hostname, to !== null), aborted])
    if (!addresses) return unavailable("address")
    // Replaced or removed meanwhile.
    if (!isSame()) return { kind: "off" }
    const values = variables()
    if (!values) return { kind: "refused" }

    const body = Buffer.from(JSON.stringify({ query, variables: values }))
    const [at] = addresses
    const host = server.hostname.replace(/^\[|\]$/g, "")
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const options: https.RequestOptions & { autoSelectFamily: boolean } = {
        method: "POST",
        hostname: to ? to.hostname : host,
        port: (to ?? server).port || 443,
        path: `${to ? to.pathname.replace(/\/$/, "") : ""}${server.pathname.replace(/\/$/, "")}/graphql`,
        headers: {
          Host: server.host, Authorization: `Bearer ${token}`, Accept: "application/json", "User-Agent": "node", "Content-Type": "application/json", "Content-Length": body.length,
          "opencti-draft-id": "", // not in a draft that the token's user has open
        },
        // Not resolved again: a name can have another address the next time.
        lookup: (_name, _options, done) => done(null, at, net.isIPv4(at) ? 4 : 6),
        autoSelectFamily: false, // it would give up on an address after 250 ms
        agent: false,
        rejectUnauthorized: true, // whatever the environment says
        ...(!net.isIP(host) && { servername: host }),
        signal: stop.signal,
      }
      const req = (to?.protocol === "http:" ? http : https).request(options, resolve)
      req.on("error", reject)
      // An answer that switches protocols (101) ends the request without an error and without an answer.
      req.on("close", () => reject(new Error("closed")))
      req.on("socket", (s) => {
        socket = s as TLSSocket
        s.once(to?.protocol === "http:" ? "connect" : "secureConnect", () => {
          connected = true
          clearTimeout(connecting)
        })
      })
      req.end(body)
    })
    res.on("error", () => {}) // the reader below hears of it
    const status = res.statusCode ?? 0
    const answer = parseObject(await readBounded(Readable.toWeb(res) as ReadableStream<Uint8Array>, MAX_ANSWER_BYTES, stop.signal))
    if (!isSame()) return { kind: "off" }
    if (status === 429) return { kind: "limited", retryAfterMs: parseRetryAfter(res.headers["retry-after"], Date.now(), MAX_WAIT_MS) }
    const codes = errorCodes(answer)
    const refusal = codes?.map((code) => (Object.hasOwn(REFUSALS, code) ? REFUSALS[code] : null)).find(Boolean) ?? (status === 401 ? "rejected" : null)
    if (refusal) {
      setPaused(refusal)
      console.warn("opencti: the server refused the request; nothing more is asked until it is tested")
      return { kind: "rejected", why: refusal }
    }
    if (codes?.some((code) => NOT_UNDERSTOOD.test(code))) return unavailable("invalid")
    if (codes) return unavailable("unavailable", true)
    const data = answer?.data
    if (status !== 200 || typeof data !== "object" || data === null) return unavailable(status >= 500 ? "unavailable" : "invalid")
    requests.down = null
    return { kind: "answer", status, body: data as Record<string, unknown> }
  } catch {
    // The reason can have the server's address in it, so nothing is made of it.
    if (stop.signal.aborted && !late) return { kind: "off" } // stopRequests
    if (socket?.authorizationError) return unavailable("certificate")
    return unavailable(late ?? (connected ? "unavailable" : "unreachable"))
  } finally {
    clearTimeout(connecting)
    clearTimeout(timer)
    requests.running.delete(stop)
  }
}

function setPaused(paused: OpenctiResult | null, more: Partial<Settings> = {}) {
  const settings = readSettings()
  if (settings) writeSettings({ ...settings, ...more, paused })
}

// ---- Lookups ----

const KNOWN = `query Known($types: [String], $value: FilterGroup, $pattern: FilterGroup) {
  stixCyberObservables(types: $types, filters: $value, first: 5) {
    edges { node { id x_opencti_score reports(first: 1) { pageInfo { globalCount } } indicators(first: 100) { edges { node { id } } pageInfo { globalCount } } } }
  }
  indicators(filters: $pattern, first: 5) { edges { node { id x_opencti_score reports(first: 1) { pageInfo { globalCount } } } } }
}`
const filter = (key: string, value: string) => ({ mode: "and", filters: [{ key: [key], values: [value] }], filterGroups: [] })
/** An indicator is found by its pattern only when that is this one alone, in its usual form. */
function variablesFor(value: string) {
  if (!net.isIP(value)) return { types: ["StixFile", "Artifact"], value: filter("hashes.SHA-256", value), pattern: filter("pattern", `[file:hashes.'SHA-256' = '${value}']`) }
  const v = net.isIPv4(value) ? 4 : 6
  return { types: [`IPv${v}-Addr`], value: filter("value", value), pattern: filter("pattern", `[ipv${v}-addr:value = '${value}']`) }
}

/**
 * What OpenCTI has about an IP address or a SHA-256 hash, unchecked. `stamp`: only while the gate has
 * this one, for a hash, which doesn't say by itself whose file it is.
 */
export async function lookupValue(raw: string, stamp?: string): Promise<Reply> {
  const { set, paused, pass } = gate()
  if (!set || paused) return { kind: "off" }
  if (pass(raw) === null) return { kind: "refused" }
  return send(KNOWN, () => {
    const now = gate()
    const value = stamp === undefined || now.stamp === stamp ? now.pass(raw) : null
    return value === null ? null : variablesFor(value)
  })
}

export const isEntryId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v)

/** The page of an entry at the configured server. Only the route that redirects there may have it. */
export function entryPage(id: string): string | null {
  const { set, settings } = gate()
  return set && settings && isEntryId(id) ? `${settings.address}/dashboard/id/${id}` : null
}

// ---- The server ----

/** Stores a token, and a server with it unless that stays the same. False when there is none yet. */
export function setServer(token: string, address?: string): boolean {
  let old: Settings | null = null
  try {
    old = readSettings()
  } catch {
    // damaged: it starts over
  }
  const to = address ?? old?.address
  if (!to) return false
  stopRequests()
  saveServer(token, { address: to, seen: old?.seen ?? NONE_SEEN, paused: "untested", version: null, expiresAt: null })
  requests.down = null
  gate() // notes which lists there are
  return true
}

export function removeServer() {
  stopRequests()
  deleteServer()
  requests.down = null
}

const VERSION = "query Version { about { version } }"
const ME = "query Me { me { capabilities { name } api_tokens { expires_at masked_token } } }"

/** From TESTED_FROM on, within its major version. */
export function isTested(version: string | null): boolean {
  const [major, minor, patch] = (version ?? "").split(/[.-]/).map(Number)
  return major === TESTED_FROM[0] && (minor > TESTED_FROM[1] || (minor === TESTED_FROM[1] && patch >= TESTED_FROM[2]))
}

/** OpenCTI shows the last four characters of a token. With two that end the same, the date isn't known. */
function expiryOf(tokens: unknown): number | null {
  const end = readToken()?.slice(-4)
  const ours = (Array.isArray(tokens) ? (tokens as Partial<Record<"expires_at" | "masked_token", unknown>>[]) : []).filter((t) => typeof t?.masked_token === "string" && end && t.masked_token.endsWith(end))
  const at = ours.length === 1 && typeof ours[0].expires_at === "string" ? Date.parse(ours[0].expires_at) : NaN
  return Number.isFinite(at) ? at : null
}

/** A refused token whose date has passed has expired. The server itself doesn't say which it is. */
export const resultOf = (paused: OpenctiResult | null, expiresAt: number | null): OpenctiResult | null =>
  paused === "rejected" && expiresAt !== null && expiresAt <= Date.now() ? "expired" : paused

/**
 * Whether lookups work: the server, its version, the token and its rights. Nothing of the log is
 * sent, and nothing is written there. Lookups begin when this succeeds.
 */
export async function testServer(): Promise<OpenctiResult> {
  const { set, problems, settings } = gate()
  if (!set || problems.length || !settings) return "off"
  const ask = async (query: string, variables: object = {}): Promise<Record<string, unknown> | OpenctiResult> => {
    const reply = await send(query, () => variables)
    if (reply.kind === "answer") return reply.body!
    if (reply.kind === "rejected") return resultOf(reply.why, settings.expiresAt)!
    return reply.kind === "unavailable" ? reply.why : reply.kind === "limited" ? "limited" : "off"
  }
  const about = await ask(VERSION)
  if (typeof about === "string") return about
  const version = (about.about as { version?: unknown } | null)?.version
  if (typeof version !== "string" || !/^\d{1,3}\.\d{1,9}\.\d{1,9}(?:-[\w.]{1,30})?$/.test(version)) return "invalid"
  const refuse = (why: OpenctiResult) => {
    setPaused(why, { version })
    return why
  }
  if (Number(version.split(".")[0]) !== TESTED_FROM[0]) return refuse("version")

  const who = await ask(ME)
  // An older 7.x that doesn't know these fields or the ones below.
  const older = (r: OpenctiResult) => (r === "invalid" && !isTested(version) ? refuse("version") : r)
  if (typeof who === "string") return older(who)
  const me = who.me as { capabilities?: unknown; api_tokens?: unknown } | null
  if (!Array.isArray(me?.capabilities)) return older("invalid")
  // A right has those below it in its name: KNOWLEDGE_KNUPDATE can read too.
  const rights = me.capabilities.map((c: { name?: unknown } | null) => String(c?.name))
  if (!rights.some((r) => r === "BYPASS" || /^KNOWLEDGE(?:_|$)/.test(r))) return refuse("forbidden")

  // The question of a lookup, about nothing.
  const none = await ask(KNOWN, { types: ["IPv4-Addr"], value: filter("value", "none"), pattern: filter("pattern", "none") })
  if (typeof none === "string") return older(none)
  setPaused(null, { version, expiresAt: expiryOf(me.api_tokens) })
  return "ok"
}
