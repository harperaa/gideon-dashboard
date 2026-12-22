import { createHash } from "node:crypto"
import { NextRequest, NextResponse } from "next/server"
import { readBytes } from "@/lib/server/analyst"
import { BODY_BUFFER_BYTES, UPLOAD_TYPE } from "@/lib/upload"

/**
 * Local-dev stand-in for gideon's operator upload, so the proxy and its dialog can be used
 * without a honeypot. It hashes the body and forgets it: nothing is stored. Answers only
 * under `next dev` with DASHBOARD_DEV_MOCK_UPLOAD=1 (set in the gitignored .env.local);
 * 404 otherwise, including in production builds.
 *
 * Point GIDEON_UPLOAD_URL at http://127.0.0.1:3000/api/dev/mock-upload/<mode>:
 *   ok        201, or 200 with `duplicate` when the same content was sent before
 *   markup    as ok, with markup and a control character as the type (must show as text)
 *   full      507 with the hashes, as when the quarantine is full
 *   limited   429 with Retry-After: 60
 *   busy      503 with Retry-After: 5
 *   large     413
 * The token must equal GIDEON_UPLOAD_TOKEN (Bearer header only), else 401.
 */
const enabled = () => process.env.NODE_ENV === "development" && process.env.DASHBOARD_DEV_MOCK_UPLOAD === "1"
const fail = (error: string, status: number, retryAfter?: string) =>
  NextResponse.json({ error }, { status, headers: retryAfter ? { "Retry-After": retryAfter } : {} })

const seen = new Set<string>()

export async function POST(req: NextRequest, { params }: { params: Promise<{ mode: string }> }) {
  if (!enabled()) return fail("not found", 404)
  const { mode } = await params
  const token = process.env.GIDEON_UPLOAD_TOKEN ?? ""
  if (!token || req.nextUrl.search || req.headers.get("authorization") !== `Bearer ${token}`) return new NextResponse("unauthorized\n", { status: 401 })
  if (mode === "limited") return fail("too many requests", 429, "60")
  if (mode === "busy") return fail("too many uploads at once", 503, "5")
  if (mode === "large") return fail("the file is too large", 413)
  if (!["ok", "markup", "full"].includes(mode)) return fail("not found", 404)
  if (req.headers.get("content-type") !== UPLOAD_TYPE) return fail("wrong content type", 415)
  const data = await readBytes(req.body, BODY_BUFFER_BYTES)
  if (data === null) return fail("the file is too large", 413)
  if (!data.byteLength) return fail("the file is empty", 400)

  const hash = (name: string) => createHash(name).update(data).digest("hex")
  const sha256 = hash("sha256")
  const stored = mode !== "full"
  const duplicate = seen.has(sha256)
  if (stored && seen.size < 1000) seen.add(sha256)
  return NextResponse.json(
    {
      sha256,
      md5: hash("md5"),
      ssdeep: "3:mockAbCdEf:mockGhIj",
      size: data.byteLength,
      mimeType: mode === "markup" ? "<img src=x onerror=alert(1)>\u0007" : UPLOAD_TYPE,
      stored,
      duplicate: stored && duplicate,
      ...(stored ? { next: "mock" } : { error: "the quarantine is full" }),
    },
    { status: stored ? (duplicate ? 200 : 201) : 507 },
  )
}
