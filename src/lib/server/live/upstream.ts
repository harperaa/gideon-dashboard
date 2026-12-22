// The one connection from this dashboard process to gideon's live event stream.
// gideon caps its stream at 16 clients, so every browser shares this connection
// (see app/api/live). It connects when the first browser subscribes and closes a
// while after the last one leaves.
import { parseLiveData, type LiveEvent, type LiveState, type LiveStatus } from "@/lib/live"
import { SseParser, type SseMessage } from "./sse"

export interface LiveConfig {
  /** The stream URL (`<base>/events`). */
  url: string
  token: string
  /** The URL for logs: origin and path only (it never holds credentials). */
  label: string
}
export type LiveConfigResult = { ok: true; config: LiveConfig } | { ok: false; error: string } | null

/**
 * GIDEON_LIVE_EVENTS_URL (base URL, or the full `…/events` URL) and GIDEON_LIVE_EVENTS_TOKEN,
 * server-side only. Empty URL: the feature is off (null). Only http(s), and no
 * credentials, query or fragment in the URL: the token goes in a header.
 */
export function liveConfig(env: Record<string, string | undefined> = process.env): LiveConfigResult {
  const raw = env.GIDEON_LIVE_EVENTS_URL?.trim()
  if (!raw) return null
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return { ok: false, error: "GIDEON_LIVE_EVENTS_URL is not a valid URL" }
  }
  // Error messages never repeat the value: it might hold a secret.
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, error: "GIDEON_LIVE_EVENTS_URL must be http or https" }
  if (u.username || u.password) return { ok: false, error: "GIDEON_LIVE_EVENTS_URL must not contain credentials; set GIDEON_LIVE_EVENTS_TOKEN" }
  if (u.search || u.hash) return { ok: false, error: "GIDEON_LIVE_EVENTS_URL must not have a query or fragment; set GIDEON_LIVE_EVENTS_TOKEN" }
  const path = u.pathname.replace(/\/+$/, "")
  u.pathname = path.endsWith("/events") ? path : `${path}/events`
  return { ok: true, config: { url: u.toString(), token: env.GIDEON_LIVE_EVENTS_TOKEN?.trim() ?? "", label: u.origin + u.pathname } }
}

/** Retry-After as milliseconds (seconds or an HTTP date), clamped to 1 s – 10 min; null when absent or unreadable. */
export function parseRetryAfter(v: string | null | undefined, now = Date.now()): number | null {
  if (!v) return null
  const s = v.trim()
  const ms = /^\d+$/.test(s) ? Number(s) * 1000 : Date.parse(s) - now
  if (!Number.isFinite(ms)) return null
  return Math.min(600_000, Math.max(1_000, ms))
}

export interface LiveListener {
  event(e: LiveEvent): void
  status(s: LiveStatus): void
}

export interface UpstreamOptions {
  config?: () => LiveConfigResult
  fetch?: typeof fetch
  /** Server-side enrichment before fan-out (kind, geo); null drops the event. */
  prepare?: (e: Pick<LiveEvent, "event" | "extra">) => Promise<LiveEvent | null> | LiveEvent | null
  log?: (msg: string) => void
  random?: () => number
  /** Close the upstream this long after the last browser leaves. */
  idleCloseMs?: number
  /** No bytes (events or keepalives) for this long: the connection is presumed dead. */
  heartbeatMs?: number
  /** Retry interval after 401 / 405 / a bad config. */
  slowRetryMs?: number
  baseBackoffMs?: number
  maxBackoffMs?: number
  /** How often a waiting retry checks for a config change. */
  configPollMs?: number
  /** A connection that lasted this long resets the backoff. */
  stableMs?: number
}

type Outcome =
  | { kind: "ended"; openMs: number }
  | { kind: "error" }
  | { kind: "busy"; retryAfterMs: number | null }
  | { kind: "unauthorized" }
  | { kind: "misconfigured"; status: number }

/** Events waiting for enrichment; more are dropped rather than queued without bound. */
const MAX_PENDING = 500

const keyOf = (r: LiveConfigResult) => (r === null ? "off" : r.ok ? `${r.config.url}\n${r.config.token}` : `error:${r.error}`)

export class LiveUpstream {
  private readonly o: Required<Omit<UpstreamOptions, "prepare">> & Pick<UpstreamOptions, "prepare">
  private listeners = new Set<LiveListener>()
  private st: LiveStatus = { state: "connecting" }
  private running = false
  private abort: AbortController | null = null
  private wake: (() => void) | null = null
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  private failures = 0
  private pending = 0
  private chain: Promise<void> = Promise.resolve()
  /** Upstream connection attempts so far. */
  attempts = 0
  /** Events dropped: invalid, oversized, or over the enrichment queue. */
  dropped = 0

  constructor(opts: UpstreamOptions = {}) {
    this.o = {
      config: opts.config ?? (() => liveConfig()),
      fetch: opts.fetch ?? ((...a) => fetch(...a)),
      prepare: opts.prepare,
      log: opts.log ?? ((m) => console.log(m)),
      random: opts.random ?? Math.random,
      idleCloseMs: opts.idleCloseMs ?? 60_000,
      heartbeatMs: opts.heartbeatMs ?? 90_000,
      slowRetryMs: opts.slowRetryMs ?? 5 * 60_000,
      baseBackoffMs: opts.baseBackoffMs ?? 1_000,
      maxBackoffMs: opts.maxBackoffMs ?? 60_000,
      configPollMs: opts.configPollMs ?? 10_000,
      stableMs: opts.stableMs ?? 30_000,
    }
  }

  get subscribers() {
    return this.listeners.size
  }

  /** The current state; "off" whenever no URL is configured. */
  status(): LiveStatus {
    return this.o.config() === null ? { state: "off" } : this.st
  }

  /** Adds a browser stream; connects on the first one. Returns the unsubscribe function. */
  subscribe(l: LiveListener): () => void {
    this.listeners.add(l)
    clearTimeout(this.idleTimer)
    this.idleTimer = undefined
    l.status(this.status())
    if (this.o.config() !== null && !this.running) this.start()
    return () => {
      if (!this.listeners.delete(l) || this.listeners.size) return
      clearTimeout(this.idleTimer)
      this.idleTimer = setTimeout(() => this.stop(), this.o.idleCloseMs)
    }
  }

  /** Closes the upstream now (also used by tests). */
  stop() {
    clearTimeout(this.idleTimer)
    this.idleTimer = undefined
    if (!this.running) return
    this.running = false
    this.abort?.abort()
    this.wake?.()
    this.st = { state: "connecting" }
  }

  private start() {
    this.running = true
    this.failures = 0
    this.setStatus({ state: "connecting" })
    // A loop from before a stop() may still be unwinding; only the newest one runs on.
    void this.loop(++this.generation)
  }
  private generation = 0
  private live(gen: number) {
    return this.running && gen === this.generation
  }

  private setStatus(s: LiveStatus) {
    if (s.state === this.st.state && s.retryAt === this.st.retryAt) return
    this.st = s
    for (const l of this.listeners) {
      try {
        l.status(s)
      } catch {
        // one broken browser stream doesn't affect the others
      }
    }
  }

  private backoff(): number {
    const exp = Math.min(this.o.maxBackoffMs, this.o.baseBackoffMs * 2 ** this.failures)
    this.failures++
    // Jitter: somewhere between half and all of the step, so dashboards don't retry in step.
    return Math.round(exp / 2 + (this.o.random() * exp) / 2)
  }

  private async loop(gen: number) {
    while (this.live(gen)) {
      const cfg = this.o.config()
      if (cfg === null) {
        this.setStatus({ state: "off" })
        this.running = false
        break
      }
      const key = keyOf(cfg)
      let state: LiveState = "reconnecting"
      let delay: number
      if (!cfg.ok) {
        this.o.log(`live events: ${cfg.error}`)
        state = "misconfigured"
        delay = this.o.slowRetryMs
      } else {
        const out = await this.connect(cfg.config, gen)
        if (!this.live(gen)) break
        const label = cfg.config.label
        switch (out.kind) {
          case "unauthorized":
            state = "unauthorized"
            delay = this.o.slowRetryMs
            this.o.log(`live events: ${label} rejected the token (401); retrying in ${Math.round(delay / 1000)} s or on a config change`)
            break
          case "misconfigured":
            state = "misconfigured"
            delay = this.o.slowRetryMs
            this.o.log(`live events: ${label} answered ${out.status}; check GIDEON_LIVE_EVENTS_URL. Retrying in ${Math.round(delay / 1000)} s`)
            break
          case "busy": {
            // A busy answer counts as a failure, so repeated 503s back off even when
            // Retry-After is 0 or tiny: the wait is the longer of the two.
            const backoff = this.backoff()
            delay = out.retryAfterMs !== null ? Math.max(out.retryAfterMs + Math.round(this.o.random() * 1000), backoff) : backoff
            this.o.log(`live events: ${label} is busy (503); retrying in ${Math.round(delay / 1000)} s`)
            break
          }
          case "ended":
            if (out.openMs >= this.o.stableMs) this.failures = 0
            delay = this.backoff()
            this.o.log(`live events: stream from ${label} ended; reconnecting in ${Math.round(delay / 1000)} s`)
            break
          default:
            delay = this.backoff()
            this.o.log(`live events: cannot reach ${label}; retrying in ${Math.round(delay / 1000)} s`)
        }
      }
      this.setStatus({ state, retryAt: Date.now() + delay })
      await this.wait(delay, key, gen)
    }
  }

  /** Sleeps `ms`, waking early on stop() or when the config changes. */
  private wait(ms: number, key: string, gen: number) {
    return new Promise<void>((resolve) => {
      const end = Date.now() + ms
      let t: ReturnType<typeof setTimeout> | undefined
      const done = () => {
        clearTimeout(t)
        if (this.wake === done) this.wake = null
        resolve()
      }
      this.wake = done
      const tick = () => {
        const left = end - Date.now()
        if (left <= 0 || !this.live(gen) || keyOf(this.o.config()) !== key) return done()
        t = setTimeout(tick, Math.min(left, this.o.configPollMs))
      }
      tick()
    })
  }

  private async connect(c: LiveConfig, gen: number): Promise<Outcome> {
    const ac = new AbortController()
    this.abort = ac
    this.attempts++
    // A connection that goes quiet for heartbeatMs (no events, no keepalives) is dropped.
    let hb: ReturnType<typeof setTimeout> | undefined
    const arm = () => {
      clearTimeout(hb)
      hb = setTimeout(() => ac.abort(), this.o.heartbeatMs)
    }
    arm()
    try {
      let res: Response
      try {
        res = await this.o.fetch(c.url, {
          headers: { Accept: "text/event-stream", ...(c.token ? { Authorization: `Bearer ${c.token}` } : {}) },
          signal: ac.signal,
          cache: "no-store",
          // Never follow a redirect: the token must only ever go to the configured host.
          redirect: "error",
        })
      } catch {
        return { kind: "error" }
      }
      const status = res.status
      if (status !== 200) void res.body?.cancel().catch(() => {})
      if (status === 401) return { kind: "unauthorized" }
      if (status === 503 || status === 429) return { kind: "busy", retryAfterMs: parseRetryAfter(res.headers.get("retry-after")) }
      if (status >= 400 && status < 500 && status !== 408) return { kind: "misconfigured", status }
      if (status !== 200 || !res.body) return { kind: "error" }
      if (!(res.headers.get("content-type") ?? "").includes("text/event-stream")) {
        void res.body.cancel().catch(() => {})
        return { kind: "misconfigured", status }
      }

      if (!this.live(gen)) return { kind: "error" }
      const opened = Date.now()
      this.setStatus({ state: "connected" })
      this.o.log(`live events: connected to ${c.label}`)
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      const parser = new SseParser()
      let discarded = 0
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          arm()
          for (const m of parser.push(decoder.decode(value, { stream: true }))) this.onMessage(m)
          // Events the parser threw away for size count as dropped too.
          this.dropped += parser.discarded - discarded
          discarded = parser.discarded
        }
      } catch {
        // dropped, aborted or timed out: reconnect below
      }
      return { kind: "ended", openMs: Date.now() - opened }
    } finally {
      clearTimeout(hb)
      ac.abort()
      if (this.abort === ac) this.abort = null
    }
  }

  private onMessage(m: SseMessage) {
    const parsed = parseLiveData(m.data)
    if (!parsed || this.pending >= MAX_PENDING) {
      this.dropped++
      return
    }
    this.pending++
    // Enrichment is async; the chain keeps events in their stream order.
    this.chain = this.chain.then(async () => {
      try {
        const e = this.o.prepare ? await this.o.prepare(parsed) : parsed
        if (!e) return
        for (const l of this.listeners) {
          try {
            l.event(e)
          } catch {
            // see setStatus
          }
        }
      } catch {
        this.dropped++
      } finally {
        this.pending--
      }
    })
  }

  /** Resolves once every received event has been passed on (for tests). */
  flushed() {
    return this.chain
  }
}
