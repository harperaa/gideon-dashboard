import { NextRequest, NextResponse } from "next/server"

/**
 * Local-dev stand-in for AlienVault OTX, so the counts can be seen without a key and without a
 * request to OTX, which `next dev` never makes. Answers only under `next dev` with
 * DASHBOARD_DEV_MOCK_OTX=1 (set in the gitignored .env.local); 404 otherwise, including in
 * production builds.
 *
 * Point DASHBOARD_DEV_OTX_URL at http://127.0.0.1:3000/api/dev/mock-otx. Any key does, except:
 *   refused-key  401 to everything
 *   limited-key  429 to everything, with a Retry-After of two minutes
 *   failing-key  503 to everything
 *   other-key    works, for another account
 * The last number of an address, or digit of a hash, decides what is known of it. While the stand-in is used,
 * 203.0.113.0/24 and 2001:db8::/32 count as public addresses.
 *
 * Pulses are kept in memory. One with "unclear" in its name is created, but the answer is an error.
 */
const enabled = () => process.env.NODE_ENV === "development" && process.env.DASHBOARD_DEV_MOCK_OTX === "1"
const fail = (detail: string, status: number, headers?: HeadersInit) => NextResponse.json({ detail }, { status, headers })

const NAMES = [
  "SSH brute force sources",
  "<img src=x onerror=alert(1)> [click](https://example.com) **bold**",
  "Right to left \u202eexample\u202c and \u0007 a bell",
  `Long ${"name ".repeat(200)}`,
]

interface Pulse {
  id: string
  name: string
  public: boolean
  TLP: string
  indicators: { id: number; indicator: string }[]
}
const g = globalThis as unknown as { __mockOtx?: { pulses: Pulse[]; ids: number } }
const store = (g.__mockOtx ??= { pulses: [], ids: 0 })
const pageOf = (results: object[]) => NextResponse.json({ count: results.length, next: null, previous: null, results })

type Context = { params: Promise<{ path: string[] }> }
function refusal(req: NextRequest) {
  if (!enabled()) return fail("not found", 404)
  const key = req.headers.get("x-otx-api-key")
  if (!key || key === "refused-key") return fail("Authentication required", 401)
  if (key === "limited-key") return fail("Too many requests", 429, { "Retry-After": "120" })
  if (key === "failing-key") return fail("Unavailable", 503)
  return null
}

export async function POST(req: NextRequest, { params }: Context) {
  const refused = refusal(req)
  if (refused) return refused
  if ((await params).path.join("/") !== "api/v1/pulses/create") return fail("not found", 404)
  const { name, public: open, TLP, indicators } = (await req.json()) as Pulse
  const pulse = { id: (++store.ids).toString(16).padStart(24, "a"), name, public: open, TLP, indicators: indicators.map(({ indicator }) => ({ id: ++store.ids, indicator })) }
  store.pulses.push(pulse)
  return name.includes("unclear") ? fail("Unavailable", 500) : NextResponse.json({ id: pulse.id, name, public: open, TLP }, { status: 201 })
}

export async function PATCH(req: NextRequest, { params }: Context) {
  const refused = refusal(req)
  if (refused) return refused
  const [, id] = /^api\/v1\/pulses\/(\w+)$/.exec((await params).path.join("/")) ?? []
  const pulse = store.pulses.find((p) => p.id === id)
  const { indicators } = (await req.json()) as { indicators: { remove?: { id: number }[] } }
  if (!pulse) return fail("not found", 404)
  pulse.indicators = pulse.indicators.filter((i) => !indicators.remove?.some((r) => r.id === i.id))
  return NextResponse.json({ id: pulse.id })
}

export async function GET(req: NextRequest, { params }: Context) {
  const refused = refusal(req)
  if (refused) return refused
  const path = (await params).path.join("/")
  if (path === "api/v1/pulses/my") return pageOf(store.pulses.map(({ id, name, public: open, TLP }) => ({ id, name, public: open, TLP })))
  const [, id, what] = /^api\/v1\/pulses\/(\w+)\/(indicators|delete)$/.exec(path) ?? []
  if (id) {
    const pulse = store.pulses.find((p) => p.id === id)
    if (!pulse) return fail("not found", 404)
    if (what === "indicators") return pageOf(pulse.indicators)
    store.pulses = store.pulses.filter((p) => p !== pulse)
    return NextResponse.json({ status: "success" })
  }
  if (path === "api/v1/users/me") return NextResponse.json({ username: "example-user", user_id: req.headers.get("x-otx-api-key") === "other-key" ? 2 : 1, pulse_count: 0 })
  const ip = /^api\/v1\/indicators\/(?:IPv[46]|file)\/([0-9a-f.:]+)\/general$/.exec(decodeURIComponent(path))?.[1]
  if (!ip) return fail("not found", 404)
  const n = parseInt(/[0-9a-f]{1,4}$/.exec(ip)?.[0] ?? "0", 16) % 8
  if (n === 7) return NextResponse.json({ indicator: ip, pulse_info: { count: "many" } })
  const count = [0, 1, 4, 0, 23, 2, 1337][n]
  return NextResponse.json({
    indicator: ip,
    pulse_info: { count, pulses: Array.from({ length: Math.min(count, 50) }, (_, i) => ({ id: i.toString(16).padStart(24, "0"), name: NAMES[i % NAMES.length] })), references: [], related: {} },
    validation: n === 3 ? [{ source: "whitelist", message: "Whitelisted IP", name: "Whitelisted IP" }] : n === 5 ? [{ source: "false_positive", message: "Known False Positive", name: "Known False Positive" }] : [],
    false_positive: [],
  })
}
