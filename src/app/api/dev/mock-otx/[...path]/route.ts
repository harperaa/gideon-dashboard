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
 * The last number of an address decides what is known of it. While the stand-in is used,
 * 203.0.113.0/24 and 2001:db8::/32 count as public addresses.
 */
const enabled = () => process.env.NODE_ENV === "development" && process.env.DASHBOARD_DEV_MOCK_OTX === "1"
const fail = (detail: string, status: number, headers?: HeadersInit) => NextResponse.json({ detail }, { status, headers })

const NAMES = [
  "SSH brute force sources",
  "<img src=x onerror=alert(1)> [click](https://example.com) **bold**",
  "Right to left \u202eexample\u202c and \u0007 a bell",
  `Long ${"name ".repeat(200)}`,
]

export async function GET(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  if (!enabled()) return fail("not found", 404)
  const key = req.headers.get("x-otx-api-key")
  if (!key || key === "refused-key") return fail("Authentication required", 401)
  if (key === "limited-key") return fail("Too many requests", 429, { "Retry-After": "120" })
  if (key === "failing-key") return fail("Unavailable", 503)
  const path = (await params).path.join("/")
  if (path === "api/v1/users/me") return NextResponse.json({ username: "example-user", user_id: 1, pulse_count: 0 })
  const ip = /^api\/v1\/indicators\/IPv[46]\/([0-9a-f.:]+)\/general$/.exec(decodeURIComponent(path))?.[1]
  if (!ip) return fail("not found", 404)
  const n = parseInt(/[0-9a-f]+$/.exec(ip)?.[0] ?? "0", 16) % 8
  if (n === 7) return NextResponse.json({ indicator: ip, pulse_info: { count: "many" } })
  const count = [0, 1, 4, 0, 23, 2, 1337][n]
  return NextResponse.json({
    indicator: ip,
    pulse_info: { count, pulses: Array.from({ length: Math.min(count, 50) }, (_, i) => ({ id: i.toString(16).padStart(24, "0"), name: NAMES[i % NAMES.length] })), references: [], related: {} },
    validation: n === 3 ? [{ source: "whitelist", message: "Whitelisted IP", name: "Whitelisted IP" }] : n === 5 ? [{ source: "false_positive", message: "Known False Positive", name: "Known False Positive" }] : [],
    false_positive: [],
  })
}
