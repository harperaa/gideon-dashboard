import { NextResponse } from "@/lib/server/response"
import { clientLimiter, readBytes } from "@/lib/server/analyst"
import { readCore } from "@/lib/server/config"
import { guardOrigin } from "@/lib/server/guard"
import { st } from "@/lib/server/lang"
import { fileLabel, sendSample, uploadConfig } from "@/lib/server/upload"
import { FILENAME_HEADER, UPLOAD_ERRORS, UPLOAD_TYPE, uploadLimit, type UploadErrorCode, type UploadFailure, type UploadResult } from "@/lib/upload"

/** gideon accepts 10 uploads a minute by default, and two at a time. */
const allow = clientLimiter(6, 10)
const MAX_AT_ONCE = 2
let running = 0
/** As gideon: how long a file may take to arrive. */
const READ_TIMEOUT_MS = 60_000
const NO_STORE = { "Cache-Control": "no-store" }

/** As for the analyst: gideon rejecting our token is a 502 here, never a 401. */
const STATUS: Record<UploadErrorCode, number> = {
  off: 404, invalid: 400, wrong_type: 415, length_required: 411, too_large: 413, rate_limited: 429, busy: 503, full: 507,
  unauthorized: 502, misconfigured: 502, failed: 502, unreachable: 502, timeout: 504,
}

function failure(code: UploadErrorCode, retryAfterMs?: number | null, result?: UploadResult) {
  const retryAfter = retryAfterMs ? Math.ceil(retryAfterMs / 1000) : undefined
  const body: UploadFailure = { error: st(UPLOAD_ERRORS[code]), code, ...(retryAfter ? { retryAfter } : {}), ...(result ? { result } : {}) }
  return NextResponse.json(body, { status: STATUS[code], headers: { ...NO_STORE, ...(retryAfter ? { "Retry-After": String(retryAfter) } : {}) } })
}

/** Whether uploads are set up. Says nothing about where, or why not. */
export async function GET() {
  const cfg = uploadConfig()
  return NextResponse.json({ enabled: cfg !== null, ready: cfg?.ok === true }, { headers: NO_STORE })
}

/** Passes one file, sent as the raw body, to gideon's quarantine. */
export async function POST(req: Request) {
  const refused = guardOrigin(req, { json: false })
  if (refused) return refused
  if (uploadConfig() === null) return failure("off")
  const type = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase()
  if (type !== UPLOAD_TYPE || req.headers.has("content-encoding")) return failure("wrong_type")
  const client = req.headers.get("x-forwarded-for")?.split(",")[0].trim().slice(0, 64) || "direct"
  const wait = allow(client)
  if (wait) return failure("rate_limited", wait)

  // The length is required because Next.js may hand over a body that was cut off (see
  // BODY_BUFFER_BYTES): without it, part of a file could be stored as if it were whole.
  const declared = req.headers.get("content-length") ?? ""
  if (!/^\d+$/.test(declared)) return failure("length_required")
  const length = Number(declared)
  // An unreadable configuration means gideon's default; gideon checks its own limit again.
  const limit = uploadLimit(await readCore().then((c) => c.config.core, () => null))
  if (length > limit) return failure("too_large")

  if (running >= MAX_AT_ONCE) return failure("busy", 5_000)
  running++
  try {
    const signal = AbortSignal.any([req.signal, AbortSignal.timeout(READ_TIMEOUT_MS)])
    const data = await readBytes(req.body, limit, signal).catch(() => undefined)
    if (data === null) return failure("too_large")
    if (!data?.byteLength || data.byteLength !== length) return failure("invalid")
    const sent = await sendSample(data, fileLabel(req.headers.get(FILENAME_HEADER)), { signal: req.signal })
    return sent.ok ? NextResponse.json(sent.result, { headers: NO_STORE }) : failure(sent.code, sent.retryAfterMs, sent.result)
  } finally {
    running--
  }
}
