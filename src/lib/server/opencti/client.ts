// The only way to OpenCTI. The token and the requests are in this file, and every value that a
// request carries goes through `pass` (../owner-check) right before it is sent. Requests go to
// the configured server only, at an address that was checked: see ./address.
// tests/opencti-client.test.ts checks that nothing else in the code does this or reads the token.
import http from "node:http"
import https from "node:https"
import net from "node:net"
import { Readable } from "node:stream"
import type { TLSSocket } from "node:tls"
import { TESTED_FROM, type OpenctiProblem, type OpenctiResult, type SharingBlock, type SharingRights } from "@/lib/opencti"
import { SHARE_TEXT, type IndicatorType } from "@/lib/share"
import { parseObject, readBounded } from "../analyst"
import { parseRetryAfter } from "../endpoint"
import { markOf } from "../otx/store"
import { attempt, NONE_SEEN, ownerCheck, seenNow } from "../owner-check"
import { MARKINGS, patternOf } from "../share/stix"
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
  /**
   * `answered`: OpenCTI itself said that this request failed, so that the next one may well succeed.
   * `sent`: it can have reached the server, so a change may have been made.
   */
  | { kind: "unavailable"; answered: boolean; why: OpenctiResult; sent: boolean }
  | { kind: "rejected"; why: OpenctiResult }
  | { kind: "off"; sent?: boolean }
  | { kind: "refused" }
/** Of requests for sharing only: OpenCTI said that it didn't do it, for a right that is missing or for what was sent. */
type Declined = { kind: "forbidden" } | { kind: "failed" }

/** What OpenCTI says with an answer that is no result: GraphQL has it in the body, whatever the status is. */
const REFUSALS: Record<string, OpenctiResult> = { AUTH_REQUIRED: "rejected", FORBIDDEN_ACCESS: "forbidden", IP_FORBIDDEN: "ip_forbidden" }
/** The query itself is wrong: another version of OpenCTI. */
const NOT_UNDERSTOOD = /^(?:GRAPHQL_|BAD_REQUEST|BAD_USER_INPUT|OPERATION_)/
/** With these, a change wasn't made. After any other error it may have been. */
const NOT_DONE = /^(?:FUNCTIONAL_ERROR|VALIDATION_ERROR|MISSING_REFERENCE_ERROR|ALREADY_DELETED_ERROR|RESOURCE_NOT_FOUND|LOCK_ERROR|DRAFT_LOCKED)$/

/** Of an answer's errors only the codes are read. Their text can have the value in it. */
function errorCodes(body: Record<string, unknown> | null): string[] | null {
  if (!Array.isArray(body?.errors)) return null
  return body.errors.map((e: { extensions?: { code?: unknown } } | null) => String(e?.extensions?.code ?? ""))
}

/**
 * Whether one of an answer's errors is about a part of the result, and not about the request as a
 * whole. Then the change can have been made, and only what it gives back couldn't be read.
 */
const isAboutPart = (body: Record<string, unknown> | null) =>
  Array.isArray(body?.errors) && body.errors.some((e: { path?: unknown } | null) => e?.path !== undefined && e?.path !== null && !(Array.isArray(e.path) && e.path.length === 1))

/**
 * One request. `variables` is called when the connection's addresses are known and nothing more is
 * waited for, so what it lets through is what is sent; null sends nothing. No redirect is followed.
 * `sharing`: a right that is missing doesn't stop the lookups, for they don't need it.
 */
async function send(query: string, variables: () => object | null): Promise<Reply>
async function send(query: string, variables: () => object | null, sharing: "read" | "change" | "add"): Promise<Reply | Declined>
async function send(query: string, variables: () => object | null, sharing?: "read" | "change" | "add"): Promise<Reply | Declined> {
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
    return { kind: "unavailable", answered, why, sent: connected }
  }
  let socket: TLSSocket | undefined
  /** Before this, nothing of the request has left. */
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
          // Without it, a marking that the server doesn't have is left out without a word. One that the user may not use is refused either way.
          ...(sharing === "add" && { "opencti-retry-number": "1" }),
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
    if (!isSame()) return { kind: "off", sent: true }
    if (status === 429) return { kind: "limited", retryAfterMs: parseRetryAfter(res.headers["retry-after"], Date.now(), MAX_WAIT_MS) }
    const codes = errorCodes(answer)
    // Something was done after all, so the errors are about the rest of it.
    if (sharing && codes && Object.values(answer?.data ?? {}).some((v) => v !== null)) return unavailable("invalid", true)
    if ((sharing === "add" || sharing === "change") && isAboutPart(answer)) return unavailable("invalid", true)
    if (sharing && codes?.includes("FORBIDDEN_ACCESS")) return { kind: "forbidden" }
    if (sharing && codes?.length && codes.every((code) => NOT_DONE.test(code) || NOT_UNDERSTOOD.test(code))) return { kind: "failed" }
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
    if (stop.signal.aborted && !late) return { kind: "off", sent: connected } // stopRequests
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
const typeOf = (value: string) => (net.isIP(value) ? `IPv${net.isIPv4(value) ? 4 : 6}-Addr` : "StixFile")
/** An indicator is found by its pattern only when that is this one alone, in its usual form. */
const variablesFor = (value: string) => ({
  types: net.isIP(value) ? [typeOf(value)] : ["StixFile", "Artifact"], value: filter(net.isIP(value) ? "value" : "hashes.SHA-256", value), pattern: filter("pattern", patternOf(value)),
})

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

/** The entries of a list in an answer, or null when it isn't one. */
export const nodes = (list: unknown): Record<string, unknown>[] | null => {
  const edges = (list as { edges?: unknown } | null)?.edges
  if (!Array.isArray(edges)) return null
  const all = edges.map((e: { node?: unknown } | null) => e?.node)
  return all.every((n) => typeof n === "object" && n !== null) ? (all as Record<string, unknown>[]) : null
}

// ---- Sharing ----
// Every value becomes an indicator of its own, and nothing else is created. Only what `Own` says is
// ours is ever changed or deleted, and by OpenCTI's ID of it alone.

/** The record that a request belongs to. */
export interface Own {
  id: string
  /** `accountMark` of the server and the user it was shared with. */
  account: string
}
/** Null while it isn't known whose the token is. The record keeps this instead of the server's address. */
export function accountMark(record: string): string | null {
  try {
    const { address, sharing } = readSettings() ?? {}
    return sharing?.user ? markOf("account", record, ["opencti", address, sharing.user].join("\n")) : null
  } catch {
    return null
  }
}

/**
 * Why there is no answer. "refused": the value may not be sent. "forbidden" and "failed": OpenCTI
 * said that it didn't do it. "unsure": it may have. "down": it didn't, and there is no use in going on.
 */
export type Not = "refused" | "forbidden" | "failed" | "unsure" | "down"

/** `read` gives null for an answer that isn't as documented. */
async function ask<T extends object>(own: Own | null, kind: "read" | "change" | "add", query: string, variables: () => object | null, read: (data: Record<string, unknown>) => T | null): Promise<T | Not> {
  const { set, paused, problems } = gate()
  if (!set || paused || problems.length) return "down"
  let isOther = false
  const reply = await send(query, () => {
    // The server or the token was replaced.
    isOther = own !== null && own.account !== accountMark(own.id)
    return isOther || gate().problems.length ? null : variables()
  }, kind)
  if (reply.kind === "answer") return read(reply.body ?? {}) ?? (kind === "read" ? "down" : "unsure")
  if (reply.kind === "forbidden" || reply.kind === "failed") return reply.kind
  if (reply.kind === "refused") return isOther ? "down" : "refused"
  return kind !== "read" && (reply.kind === "unavailable" || reply.kind === "off") && reply.sent ? "unsure" : "down"
}
/** For a request with a value: checked right before it is sent, and only while the gate has the same stamp. `isOpen`: whether anything else speaks against it by then. */
const checked = (value: string, stamp: string, variables: (value: string) => object, isOpen = () => true) => () => {
  const now = gate()
  return now.stamp === stamp && now.pass(value) === value && isOpen() ? variables(value) : null
}

/** An indicator as OpenCTI has it now. Its texts aren't kept. */
export interface Remote {
  id: string
  pattern: string
  /** When OpenCTI says that it expires. */
  until: string | null
  /** The token's user created it, and nobody else has since: OpenCTI adds each who does. */
  isOurs: boolean
  /** Somebody else is among those who created it. */
  isOthers: boolean
  /** The token's user is among them. */
  isShared: boolean
  /** The IDs of its markings, sorted. */
  marks: string[]
  isAmber: boolean
  /** Nothing was linked with it or added to it, and its texts are ours. OpenCTI also counts links that the token's user may not see. */
  isUnused: boolean
}
/** The markings of what is shared, as in `marks`. */
export const ONLY_AMBER: readonly string[] = [MARKINGS.amber]
const INDICATOR = "id pattern name description valid_until numberOfConnectedElement creators { id } objectMarking { standard_id }"
const DESCRIPTIONS: readonly unknown[] = [SHARE_TEXT.ip, SHARE_TEXT.sha256]
function remoteOf(v: unknown): Remote | null {
  const n = v as Record<"id" | "pattern" | "name" | "description" | "valid_until" | "numberOfConnectedElement" | "creators" | "objectMarking", unknown> | null | undefined
  if (!isEntryId(n?.id) || typeof n.pattern !== "string" || !Array.isArray(n.creators) || !Number.isInteger(n.numberOfConnectedElement)) return null
  const user = readSettings()?.sharing?.user
  const creators = n.creators.map((c: { id?: unknown } | null) => c?.id)
  // One without a proper ID is like no other, so it counts as one that isn't ours.
  const marks = Array.isArray(n.objectMarking)
    ? n.objectMarking.map((m: { standard_id?: unknown } | null) => (typeof m?.standard_id === "string" && /^marking-definition--[0-9a-f-]{36}$/.test(m.standard_id) ? m.standard_id : "?")).sort()
    : []
  const until = typeof n.valid_until === "string" ? new Date(n.valid_until) : null
  return {
    id: n.id, pattern: n.pattern, until: until && Number.isFinite(until.getTime()) ? until.toISOString() : null,
    isOurs: !!user && creators.length === 1 && creators[0] === user,
    isOthers: creators.some((c) => c !== user),
    isShared: !!user && creators.includes(user),
    marks, isAmber: marks.includes(MARKINGS.amber),
    // The markings are links too.
    isUnused: n.numberOfConnectedElement === marks.length && DESCRIPTIONS.includes(n.description) && n.pattern === patternOf(String(n.name)),
  }
}

/** Whether there is an indicator of just this value. One that the token's user may not see isn't found. */
export const findIndicator = (own: Own, value: string, stamp: string) =>
  ask(own, "read", "query Existing($pattern: FilterGroup) { indicators(filters: $pattern, first: 1) { edges { node { id } } } }",
    checked(value, stamp, (v) => ({ pattern: filter("pattern", patternOf(v)) })), (data) => {
      const found = nodes(data.indicators)
      return found && { exists: found.length > 0 }
    })

/** Creates one. There is no way to have OpenCTI refuse that when it has one already: then it is that one, with its creators. */
export const addIndicator = (own: Own, { type, value, until }: { type: IndicatorType; value: string; until?: string }, stamp: string, isOpen?: () => boolean) =>
  ask(own, "add", `mutation Share($input: IndicatorAddInput!) { indicatorAdd(input: $input) { ${INDICATOR} } }`, checked(value, stamp, (v) => ({
    input: {
      pattern_type: "stix", pattern: patternOf(v), name: v, description: SHARE_TEXT[type], x_opencti_main_observable_type: typeOf(v), createObservables: false,
      valid_from: `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`, ...(until && { valid_until: until }), objectMarking: [MARKINGS.amber],
    },
  }), isOpen), (data) => remoteOf(data.indicatorAdd))

/** Sets when it expires: at creation, OpenCTI can put a date of its own in place of the one it was given. */
export const setExpiry = (own: Own, id: string, until: string) =>
  ask(own, "change", `mutation Expire($id: ID!, $input: [EditInput!]!) { indicatorFieldPatch(id: $id, input: $input) { ${INDICATOR} } }`,
    () => ({ id, input: [{ key: "valid_until", value: [until] }] }), (data) => remoteOf(data.indicatorFieldPatch))

/** `it` is null when it isn't there, or when the token's user may not see it. */
export const readIndicator = (own: Own, id: string) =>
  ask(own, "read", `query One($id: String!) { indicator(id: $id) { ${INDICATOR} } }`, () => ({ id }), ({ indicator }) => {
    const it = indicator === null ? null : remoteOf(indicator)
    return indicator !== null && it?.id !== id ? null : { it }
  })

export const deleteIndicator = (own: Own, id: string) =>
  ask(own, "change", "mutation Remove($id: ID!) { indicatorDelete(id: $id) }", () => ({ id }), (data) => (data.indicatorDelete === id ? { id } : null))

/** More than this isn't read, and then nothing is concluded from what isn't in it. */
const MAX_LISTED = 500
const listedBy = (more: object[]) => ({ mode: "and", filters: [{ key: ["creator_id"], values: [readSettings()?.sharing?.user] }, ...more], filterGroups: [] })
/** Null when one of them isn't as documented. */
function listFrom<T>(list: unknown, read: (node: Record<string, unknown>) => T | null): { all: T[]; isComplete: boolean } | null {
  const all = nodes(list)?.map(read)
  const next = (list as { pageInfo?: { hasNextPage?: unknown } | null } | null)?.pageInfo?.hasNextPage
  return all?.every((x) => x !== null) && typeof next === "boolean" ? { all: all as T[], isComplete: !next } : null
}

/** What the token's user has in the server's trash: OpenCTI's ID of the entry there, and of the indicator. */
export const readTrash = (own: Own) =>
  ask(own, "read", `query Trash($filters: FilterGroup) { deleteOperations(first: ${MAX_LISTED}, orderBy: created_at, orderMode: desc, filters: $filters) { edges { node { id main_entity_id } } pageInfo { hasNextPage } } }`,
    () => ({ filters: listedBy([{ key: ["main_entity_type"], values: ["Indicator"] }]) }),
    (data) => listFrom(data.deleteOperations, ({ id, main_entity_id: of }) => (isEntryId(id) && isEntryId(of) ? { id, of } : null)))

/** Deletes one entry of the trash for good. */
export const emptyFromTrash = (own: Own, entry: string) =>
  ask(own, "change", "mutation Empty($id: ID!) { deleteOperationConfirm(id: $id) }", () => ({ id: entry }), (data) => (data.deleteOperationConfirm === entry ? { id: entry } : null))

/** The indicators that the token's user created in between. No value is sent for this. */
export const indicatorsBetween = (own: Own, from: number, to: number) =>
  ask(own, "read", `query Created($filters: FilterGroup) { indicators(first: ${MAX_LISTED}, orderBy: created_at, orderMode: desc, filters: $filters) { edges { node { ${INDICATOR} } } pageInfo { hasNextPage } } }`,
    () => ({ filters: listedBy([{ key: ["created_at"], values: [new Date(from).toISOString()], operator: "gt" }, { key: ["created_at"], values: [new Date(to).toISOString()], operator: "lt" }]) }), (data) => listFrom(data.indicators, remoteOf))

const RIGHTS = `query Rights {
  about { version }
  me { id capabilities { name } allowed_marking { standard_id } effective_confidence_level { max_confidence } }
  settings { platform_trash_enabled }
}`
/** What an account has. A right has those below it in its name: KNOWLEDGE_KNUPDATE can read too. */
const hasRight = (capabilities: unknown[], right: string) =>
  capabilities.map((c) => String((c as { name?: unknown } | null)?.name)).some((name) => name === "BYPASS" || name === right || name.startsWith(`${right}_`))

/**
 * Reads what sharing needs and notes it. Nothing is written at the server. `hasTrash`: what is
 * deleted there goes to its trash first. "down": it gave no answer, and nothing is noted.
 */
export async function readRights(): Promise<(SharingRights & { hasTrash: boolean }) | "down"> {
  const found = await ask(null, "read", RIGHTS, () => ({}), (data) => {
    const version = (data.about as { version?: unknown } | null)?.version
    const me = data.me as { id?: unknown; capabilities?: unknown; allowed_marking?: unknown; effective_confidence_level?: { max_confidence?: unknown } | null } | null
    if (typeof version !== "string" || !isEntryId(me?.id) || !Array.isArray(me.capabilities)) return null
    const { capabilities, allowed_marking: markings, effective_confidence_level: confidence } = me
    const blocks: SharingBlock[] = []
    if (!isTested(version)) blocks.push("version")
    if (!hasRight(capabilities, "KNOWLEDGE_KNUPDATE")) blocks.push("create")
    if (!Array.isArray(markings) || !markings.some((m: { standard_id?: unknown } | null) => m?.standard_id === MARKINGS.amber)) blocks.push("amber")
    if (!Number.isInteger(confidence?.max_confidence)) blocks.push("confidence")
    const hasTrash = (data.settings as { platform_trash_enabled?: unknown } | null)?.platform_trash_enabled !== false
    return { user: me.id, blocks, canDelete: hasRight(capabilities, "KNOWLEDGE_KNUPDATE_KNDELETE"), hasTrash }
  })
  if (found === "down") return "down"
  const settings = readSettings()
  // An older version may not know the question, and then the version is what is wrong.
  const unread: SharingBlock = settings?.version && !isTested(settings.version) ? "version" : "unknown"
  const { hasTrash, ...sharing } = typeof found === "string" ? { user: null, blocks: [unread], canDelete: false, hasTrash: true } : found
  if (settings) writeSettings({ ...settings, sharing })
  return { blocks: sharing.blocks, canDelete: sharing.canDelete, hasTrash }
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
  saveServer(token, { address: to, seen: old?.seen ?? NONE_SEEN, paused: "untested", version: null, expiresAt: null, sharing: null })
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

/**
 * What to say about sharing. An earlier version of the dashboard may have stored "version" for one
 * that is supported by now. It stays blocked until a test, for the rest may not have been read.
 */
export const blocksOf = ({ version, sharing }: Pick<Settings, "version" | "sharing">): SharingBlock[] =>
  (sharing?.blocks ?? ["unknown"]).map((b) => (b === "version" && isTested(version) ? "retest" : b))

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
  if (!hasRight(me.capabilities, "KNOWLEDGE")) return refuse("forbidden")

  // The question of a lookup, about nothing.
  const none = await ask(KNOWN, { types: ["IPv4-Addr"], value: filter("value", "none"), pattern: filter("pattern", "none") })
  if (typeof none === "string") return older(none)
  // Lookups work, whatever comes of the next question.
  const sharing = isTested(version) ? null : { user: null, blocks: ["version" as const], canDelete: false }
  setPaused(null, { version, expiresAt: expiryOf(me.api_tokens), sharing })
  await readRights()
  return "ok"
}
