// Refuses requests with a body that may not send one, before any of it is read.
//
// src/proxy.ts can't do this. For every method except GET and HEAD, Next.js 16.4 starts
// copying the body into memory before it calls the proxy, and holds back the proxy's answer
// until the whole body has arrived (runMiddleware in next/dist/server/next-server.js, with
// getCloneableBody in body-streams.js). experimental.proxyClientMaxBodySize only limits how
// much is kept, for all routes alike. So this looks at the headers before Next.js's own
// request listener runs. The proxy still checks the login of every request.
//
// It also refuses every request, with or without a body, when DASHBOARD_ALLOW_NO_AUTH would
// open a server that listens beyond loopback despite its DASHBOARD_HOST: only here is the
// server's real address known.
//
// And in production it closes upgrade requests (WebSocket), because the dashboard has no route
// for them. `next dev` needs them for hot reload.
import http, { type IncomingMessage, type ServerResponse } from "node:http"
import type { Duplex } from "node:stream"
import { buildCsp, SECURITY_HEADERS } from "@/lib/security-headers"
import { BODY_BUFFER_BYTES, UPLOAD_ERRORS } from "@/lib/upload"
import { st } from "./lang"
import { checkLogin, loginRefusal, noAuthExposed, type Refusal } from "./login"

/** The largest body outside sample uploads: a 1 MiB file tree or spec, with room for JSON escaping. */
export const MAX_BODY_BYTES = 4 * 1024 * 1024

/** The routes that take a sample: the real one, and its stand-in under `next dev`. */
const UPLOAD_PATH = /^\/api\/(?:artifacts\/upload|dev\/mock-upload\/[^/?]+\/artifacts)(?:\?|$)/

/** How long a refused client may take to read the answer before the connection is cut. */
const LINGER_MS = 1000

const json = (status: number, error: string): Refusal => ({
  status,
  headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  body: JSON.stringify({ error }),
})

/** The answer to every upgrade request, with or without the login. */
const NO_UPGRADE: Refusal = {
  status: 400,
  headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  body: "WebSocket is not supported",
}

/** Why a request's body must not be read, or null when Next.js may have the request. */
export function bodyRefusal(req: Pick<IncomingMessage, "headers" | "url">): Refusal | null {
  const length = req.headers["content-length"]
  const chunked = req.headers["transfer-encoding"] !== undefined
  if (!chunked && !Number(length ?? 0)) return null // no body: the proxy answers just as fast
  const access = checkLogin(req.headers.authorization)
  if (access !== "allowed") return loginRefusal(access)
  // Without a length the limit couldn't be checked up front. Browsers always send one.
  if (chunked) return json(411, st(UPLOAD_ERRORS.length_required))
  const upload = UPLOAD_PATH.test(req.url ?? "")
  if (Number(length) > (upload ? BODY_BUFFER_BYTES : MAX_BODY_BYTES)) return json(413, st(upload ? UPLOAD_ERRORS.too_large : "请求内容过大"))
  return null
}

/**
 * Answers on the socket itself and stops reading. Through `res`, Node.js would read and
 * discard the rest of the body. The connection is cut a moment later rather than at once,
 * because a reset could reach the client before the answer does.
 */
function refuse(req: IncomingMessage, r: Refusal) {
  const { socket } = req
  req.on("error", () => {}) // the connection ends before the body does
  req.pause()
  const headers = {
    ...r.headers,
    ...SECURITY_HEADERS,
    "Content-Security-Policy": buildCsp(btoa(crypto.randomUUID())),
    "Content-Length": Buffer.byteLength(r.body),
    Date: new Date().toUTCString(),
    Connection: "close",
  }
  const head = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`)
  socket.end(`HTTP/1.1 ${r.status} ${http.STATUS_CODES[r.status]}\r\n${head.join("")}\r\n${req.method === "HEAD" ? "" : r.body}`)
  const cut = setTimeout(() => socket.destroy(), LINGER_MS)
  cut.unref()
  socket.once("close", () => clearTimeout(cut))
}

const INSTALLED = Symbol.for("gideon-dashboard.body-gate")

/**
 * Puts the gate in front of the request listeners of `target`: by default every HTTP server
 * of this process, because Next.js doesn't hand out the one it created.
 */
export function installBodyGate(target: http.Server = http.Server.prototype) {
  if (Object.hasOwn(target, INSTALLED)) return // `next dev` may run this again
  Object.defineProperty(target, INSTALLED, { value: true })
  const emit = target.emit
  /** The latest answer on each connection. */
  const latest = new WeakMap<Duplex, ServerResponse>()
  target.emit = function (this: http.Server, event: string | symbol, ...args: unknown[]) {
    // Spelled out, so that `next build` fixes it to "production".
    if (event === "upgrade" && process.env.NODE_ENV === "production") {
      const [req, socket] = args as [IncomingMessage, Duplex]
      socket.on("error", () => {}) // Node.js has taken its own listener off
      const before = latest.get(socket)
      // Sent before an earlier request was answered: as below, there is no place for this answer yet.
      if (before && !before.writableFinished) socket.destroy()
      else refuse(req, NO_UPGRADE)
      return true
    }
    if (event === "request") {
      const [req, res] = args as [IncomingMessage, ServerResponse]
      latest.set(req.socket, res)
      // The address the server really listens on, however it was started.
      const bound = this.address()
      const exposed = noAuthExposed(typeof bound === "object" ? bound?.address : undefined)
      const refusal = exposed ? loginRefusal("unconfigured") : bodyRefusal(req)
      if (refusal) {
        // A pipelined request, sent before an earlier one was answered: its answer has no place yet.
        if (res.socket) refuse(req, refusal)
        else req.socket.destroy()
        return true
      }
    }
    return Reflect.apply(emit, this, [event, ...args])
  } as typeof emit
}
