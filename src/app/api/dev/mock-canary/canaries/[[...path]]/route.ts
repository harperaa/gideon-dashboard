import { randomBytes } from "node:crypto"
import { NextRequest, NextResponse } from "next/server"
import { CANARY_MSG, MAX_CANARY_BODY, MAX_HITS, parseMint, PROMPT_BAIT, type Canary } from "@/lib/canary"
import { parseObject, readBounded } from "@/lib/server/analyst"

/**
 * Local-dev stand-in for gideon's canary API, so the page can be used without a honeypot.
 * Canaries live in memory; as with gideon, only the answer to a POST has a value. Answers
 * only under `next dev` with DASHBOARD_DEV_MOCK_CANARY=1 (set in the gitignored
 * .env.local); 404 otherwise, including in production builds.
 *
 * Point GIDEON_CANARY_URL at http://127.0.0.1:3000/api/dev/mock-canary. The token must
 * equal GIDEON_CANARY_TOKEN (Bearer header only), else 401.
 */
const enabled = () => process.env.NODE_ENV === "development" && process.env.DASHBOARD_DEV_MOCK_CANARY === "1"
const fail = (error: string, status: number) => NextResponse.json({ error }, { status })

type Meta = Omit<Canary, "revokedAt" | "lastHitAt"> & { revokedAt?: string; lastHitAt?: string }
interface Store {
  canaries: Map<string, Meta>
  hits: Map<string, object[]>
}
const g = globalThis as typeof globalThis & { __mockCanaries?: Store }

function seed(): Store {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
  const database: Meta = {
    id: "app-database", type: "credential", label: "app-database", createdAt: ago(5000),
    placements: [{ service: "ftp", location: "/backup/.env" }], hitCount: 3, lastHitAt: ago(4),
  }
  const report: Meta = { id: "old-report", type: "url", label: "Old <b>report</b>", createdAt: ago(9000), revokedAt: ago(600), placements: [], hitCount: 0 }
  const hit = (minutes: number, ip: string, Protocol: string, Where: string, HitCount: number) => ({
    DateTime: ago(minutes), Msg: CANARY_MSG, Status: "Stateless", ID: `mock-${HitCount}`, Protocol, SourceIp: ip, SourcePort: String(50000 + HitCount),
    RemoteAddr: `${ip}:${50000 + HitCount}`, Description: `${Protocol} decoy <i>${HitCount}</i>`,
    Canary: { CanaryID: database.id, Type: database.type, Label: database.label, PlacedIn: [{ Service: "ftp", Location: "/backup/.env" }], Where, FirstHit: HitCount === 1, HitCount },
  })
  const bait: Meta = {
    id: "prompt-bait-ssh-22-0a1b2c3d4e", type: PROMPT_BAIT, label: "ssh :22", createdAt: ago(5000),
    placements: [{ service: "ssh", location: ":22" }], hitCount: 1, lastHitAt: ago(90),
  }
  const followed = hit(90, "198.51.100.73", "SSH", "command", 1)
  followed.Canary = { ...followed.Canary, CanaryID: bait.id, Type: bait.type, Label: bait.label, PlacedIn: [{ Service: "ssh", Location: ":22" }], ...{ Action: "echo" } }
  return {
    canaries: new Map([database, report, bait].map((c) => [c.id, c])),
    hits: new Map([[bait.id, [followed]], [database.id, [hit(4, "203.0.113.77", "HTTP", "http_login", 3), hit(50, "198.51.100.23", "TELNET", "telnet_login", 2), hit(200, "192.0.2.44", "SSH", "ssh_login", 1)]]]),
  }
}

type Ctx = { params: Promise<{ path?: string[] }> }

/** The store, or the refusal. */
function open(req: NextRequest): Store | NextResponse {
  if (!enabled()) return fail("not found", 404)
  const token = process.env.GIDEON_CANARY_TOKEN ?? ""
  if (!token || req.headers.get("authorization") !== `Bearer ${token}`) return new NextResponse("unauthorized\n", { status: 401 })
  return (g.__mockCanaries ??= seed())
}

export async function GET(req: NextRequest, { params }: Ctx) {
  const store = open(req)
  if (store instanceof NextResponse) return store
  const [id, sub, ...rest] = (await params).path ?? []
  if (id === undefined) return NextResponse.json({ canaries: [...store.canaries.values()] })
  const canary = store.canaries.get(id)
  if (!canary || rest.length || (sub !== undefined && sub !== "hits")) return fail("no such canary", 404)
  if (!sub) return NextResponse.json(canary)
  return NextResponse.json({ hits: (store.hits.get(id) ?? []).slice(0, Number(req.nextUrl.searchParams.get("limit")) || MAX_HITS) })
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const store = open(req)
  if (store instanceof NextResponse) return store
  if ((await params).path) return fail("method not allowed", 405)
  const mint = parseMint(parseObject(await readBounded(req.body, MAX_CANARY_BODY)))
  if (!mint) return fail("invalid canary", 400)
  const random = randomBytes(6).toString("hex")
  const id = mint.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 63).replace(/^-|-$/g, "") || `canary-${random}`
  if (store.canaries.has(id)) return fail("a canary with this label exists", 409)
  const meta: Meta = { id, type: mint.type, label: mint.label, createdAt: new Date().toISOString(), placements: mint.placements, hitCount: 0 }
  store.canaries.set(id, meta)
  const value =
    mint.type === "credential"
      ? { username: mint.username ?? `svc-${random.slice(0, 4)}`, password: `example-${random}` }
      : { value: mint.type === "url" ? `/share/example-${random}` : `sk_prod_EXAMPLE${random}` }
  return NextResponse.json({ ...meta, ...value }, { status: 201 })
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const store = open(req)
  if (store instanceof NextResponse) return store
  const path = (await params).path ?? []
  if (path.length !== 1) return fail("method not allowed", 405)
  const canary = store.canaries.get(path[0])
  if (!canary) return fail("no such canary", 404)
  canary.revokedAt ??= new Date().toISOString()
  return new NextResponse(null, { status: 204 })
}
