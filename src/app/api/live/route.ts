import type { LiveEvent, LiveStatus } from "@/lib/live"
import { normalizeQuery, searchMatcher } from "@/lib/search"
import { maskOut, queryOf } from "@/lib/server/always-mask"
import { liveConfig, liveUpstream } from "@/lib/server/live"
import { searchGeoIps } from "@/lib/server/query"
import { NextRequest, NextResponse } from "@/lib/server/response"
import { onStop } from "@/lib/server/shutdown"

/**
 * Live events for the browser, as text/event-stream (behind the dashboard's Basic auth).
 * Every browser shares one upstream connection to gideon (lib/server/live). Messages:
 *   event: status  {"state": "connected" | "reconnecting" | …, "retryAt"?}
 *   event: event   a LiveEvent (see lib/live): known fields, kind, geo, `extra`
 * plus a keepalive comment every 15 s. `q` limits events to the global search.
 * With no live source configured the stream says "off" once and ends; the pages
 * then keep polling as before.
 */

const MAX_STREAMS = 32
const KEEPALIVE_MS = 15_000
/** Queued messages a slow browser may fall behind by before events are dropped for it. */
const MAX_BEHIND = 256

/** Open browser streams, per process. */
const g = globalThis as unknown as { __liveStreams?: { open: number } }
const streams = (g.__liveStreams ??= { open: 0 })

const HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  // no-store: never cached anywhere; no-transform: no compression, which would hold messages back.
  "Cache-Control": "no-store, no-transform",
  "X-Accel-Buffering": "no",
}

/** Masked like every answer (lib/server/response), which a stream does not go through. */
const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(maskOut(data))}\n\n`

export async function GET(req: NextRequest) {
  // EventSource and fetch send "empty"; anything else (an <img>, <script>, <iframe>
  // pointed here) is refused, so it can't hold a stream slot.
  const dest = req.headers.get("sec-fetch-dest")
  if (dest !== null && dest !== "empty") return NextResponse.json({ error: "forbidden" }, { status: 403 })
  const enc = new TextEncoder()
  if (liveConfig() === null) {
    const off: LiveStatus = { state: "off" }
    return new Response(enc.encode(`retry: 300000\n\n${frame("status", off)}`), { headers: HEADERS })
  }
  if (streams.open >= MAX_STREAMS) {
    return NextResponse.json({ error: "too many live streams" }, { status: 503, headers: { "Retry-After": "30" } })
  }
  // The slot is taken before any await, so concurrent requests can't all pass the check.
  streams.open++
  let released = false
  const release = () => {
    if (released) return
    released = true
    streams.open--
  }
  let matches: ((e: LiveEvent["event"]) => boolean) | null
  try {
    const q = normalizeQuery(queryOf(req).get("q"))
    matches = q ? searchMatcher(q, await searchGeoIps(q)) : null
  } catch (err) {
    release()
    throw err
  }

  let cleanup = release
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false
      const send = (s: string) => {
        if (closed || (controller.desiredSize ?? 0) < -MAX_BEHIND) return
        try {
          controller.enqueue(enc.encode(s))
        } catch {
          cleanup()
        }
      }
      send("retry: 5000\n\n")
      let unsubscribe: () => void
      try {
        unsubscribe = liveUpstream().subscribe({
          event: (e: LiveEvent) => {
            if (!matches || matches(e.event)) send(frame("event", e))
          },
          status: (s: LiveStatus) => send(frame("status", s)),
        })
      } catch (err) {
        closed = true
        release()
        controller.error(err)
        return
      }
      const keepalive = setInterval(() => send(": keepalive\n\n"), KEEPALIVE_MS)
      let forget = () => {}
      cleanup = () => {
        if (closed) return
        closed = true
        forget()
        clearInterval(keepalive)
        unsubscribe()
        release()
        try {
          controller.close()
        } catch {
          // already closed or errored
        }
      }
      // The browser opens a new stream after the retry delay above.
      forget = onStop(cleanup)
      if (req.signal.aborted) cleanup()
      else req.signal.addEventListener("abort", cleanup, { once: true })
    },
    cancel() {
      cleanup()
    },
  })
  return new Response(stream, { headers: HEADERS })
}
