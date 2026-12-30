import { createHash } from "node:crypto"
import { NextRequest, NextResponse } from "next/server"

/**
 * Local-dev stand-in for OpenCTI, so lookups and sharing can be seen without a server; `next dev`
 * never asks another one. What is shared is kept until it stops. Answers only under `next dev` with DASHBOARD_DEV_MOCK_OPENCTI=1 (set in the
 * gitignored .env.local); 404 otherwise, including in production builds.
 *
 * Point DASHBOARD_DEV_OPENCTI_URL at http://127.0.0.1:3000/api/dev/mock-opencti, and enter
 * https://203.0.113.10 as the server's address. Any token does, except:
 *   refused-token    not valid
 *   blocked-token    not from this address
 *   weak-token       without the right to read
 *   expiring-token   expires in three days
 *   old-token        a server of version 6
 *   older-token      a server of version 7 that is older than what was tested
 *   failing-token    503 to everything
 *   keeping-token    without the right to delete
 *   unclear-token    creates what is shared, and answers with an error
 * The last number of an address or hash decides what is known of it. While the stand-in is used,
 * 203.0.113.0/24 and 2001:db8::/32 count as public addresses.
 */
const enabled = () => process.env.NODE_ENV === "development" && process.env.DASHBOARD_DEV_MOCK_OPENCTI === "1"
const error = (code: string) => NextResponse.json({ data: null, errors: [{ message: "stand-in", extensions: { code } }] })
const idOf = (text: string) => createHash("sha256").update(text).digest("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, "$1-$2-$3-$4-$5")
const listOf = (nodes: object[]) => ({ edges: nodes.map((node) => ({ node })), pageInfo: { globalCount: nodes.length, hasNextPage: false } })

const USER = idOf("user")
const AMBER = "marking-definition--f88d31f6-486f-44da-b317-01333bde0b82"
type Indicator = { id: string; pattern: string; created_at: string } & Record<string, unknown>
const g = globalThis as unknown as { __mockOpencti?: { all: Map<string, Indicator>; trash: Map<string, string> } }
const there = (g.__mockOpencti ??= { all: new Map(), trash: new Map() })

interface Variables {
  id?: string
  value?: { filters: { values: string[] }[] }
  pattern?: { filters: { values: string[] }[] }
  input?: Record<string, unknown> | { value: string[] }[]
}
/** Sharing: the answer to the query of this name, or null when it is none of these. */
function shared(name: string, { id = "", pattern, input }: Variables, token: string) {
  const { all, trash } = there
  switch (name) {
    case "Existing":
      return { indicators: listOf([...all.values()].filter((i) => i.pattern === pattern!.filters[0].values[0])) }
    case "Share": {
      const { pattern: text, name: called, description, valid_until = null } = input as Record<string, unknown>
      const i: Indicator = {
        id: idOf(`indicator ${text}`), pattern: String(text), name: called, description, valid_until, creators: [{ id: USER }], objectMarking: [{ standard_id: AMBER }], numberOfConnectedElement: 1,
        created_at: new Date().toISOString(),
      }
      all.set(i.id, i)
      return token === "unclear-token" ? undefined : { indicatorAdd: i }
    }
    case "Expire":
      return { indicatorFieldPatch: Object.assign(all.get(id)!, { valid_until: (input as { value: string[] }[])[0].value[0] }) }
    case "One":
      return { indicator: all.get(id) ?? null }
    case "Remove":
      all.delete(id)
      trash.set(idOf(`trash ${id}`), id)
      return { indicatorDelete: id }
    case "Trash":
      return { deleteOperations: listOf([...trash].map(([entry, of]) => ({ id: entry, main_entity_id: of }))) }
    case "Empty":
      trash.delete(id)
      return { deleteOperationConfirm: id }
    case "Created":
      return { indicators: listOf([...all.values()]) }
    default:
      return null
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  if (!enabled() || (await params).path.join("/") !== "graphql") return NextResponse.json({ error: "not found" }, { status: 404 })
  const token = req.headers.get("authorization")?.replace(/^Bearer /, "")
  if (token === "failing-token") return NextResponse.json({}, { status: 503 })
  if (token === "blocked-token") return error("IP_FORBIDDEN")
  if (!token || token === "refused-token") return error("AUTH_REQUIRED")
  const { query, variables } = (await req.json()) as { query: string; variables: Variables }
  const name = /^\s*(?:query|mutation) (\w+)/.exec(query)?.[1] ?? ""

  const about = { version: token === "old-token" ? "6.9.4" : token === "older-token" ? "7.260224.0" : "7.261229.0" }
  if (name === "Version") return NextResponse.json({ data: { about } })
  if (name === "Rights") {
    const rights = ["KNOWLEDGE", "KNOWLEDGE_KNUPDATE", ...(token === "keeping-token" ? [] : ["KNOWLEDGE_KNUPDATE_KNDELETE"])]
    const me = { id: USER, capabilities: rights.map((right) => ({ name: right })), allowed_marking: [{ standard_id: AMBER }], effective_confidence_level: { max_confidence: 80 } }
    return NextResponse.json({ data: { about, me, settings: { platform_trash_enabled: true } } })
  }
  const answer = shared(name, variables, token)
  if (answer === undefined) return NextResponse.json({}, { status: 500 })
  if (answer) return NextResponse.json({ data: answer })
  if (name === "Me") {
    const expires_at = token === "expiring-token" ? new Date(Date.now() + 3 * 24 * 60 * 60_000).toISOString() : null
    return NextResponse.json({ data: { me: { capabilities: token === "weak-token" ? [] : [{ name: "KNOWLEDGE" }], api_tokens: [{ expires_at, masked_token: `****${token.slice(-4)}` }] } } })
  }
  const value = variables.value?.filters[0].values[0] ?? "none"
  const n = value === "none" ? 0 : parseInt(value.slice(-1), 16) % 5
  if (!n) return NextResponse.json({ data: { stixCyberObservables: listOf([]), indicators: listOf([]) } })
  if (n === 4) return NextResponse.json({ data: { stixCyberObservables: "odd" } })
  const linked = Array.from({ length: n - 1 }, (_, i) => ({ id: idOf(`${value} ${i}`) }))
  const entry = { id: idOf(value), x_opencti_score: n === 2 ? null : 25 * n, reports: { pageInfo: { globalCount: n * 3 } }, indicators: listOf(linked) }
  return NextResponse.json({ data: { stixCyberObservables: listOf([entry]), indicators: listOf([]) } })
}
