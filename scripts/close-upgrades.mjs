// Refuses upgrade requests (WebSocket) in production: the dashboard has no route for them.
//
// scripts/serve.mjs installs this before it loads Next.js, so it works from the first
// connection on. The body gate (src/lib/server/body-gate.ts) is installed later, when the port
// is already open. `next dev` needs upgrades for hot reload and doesn't get this.
import http from "node:http"

/** How long a refused client may take to read the answer before the connection is cut. */
const LINGER_MS = 1000
/** How long an earlier request on the same connection may still take. */
const WAIT_MS = 5000

const BODY = "WebSocket is not supported"

function cutAfter(ms, socket) {
  const cut = setTimeout(() => socket.destroy(), ms)
  cut.unref()
  socket.once("close", () => clearTimeout(cut))
}

function refuse(req, socket) {
  cutAfter(LINGER_MS, socket)
  if (!socket.writable) return // the earlier answer was the last one
  const head = [
    "HTTP/1.1 400 Bad Request",
    "Content-Type: text/plain; charset=utf-8",
    `Content-Length: ${Buffer.byteLength(BODY)}`,
    "Cache-Control: no-store",
    "X-Content-Type-Options: nosniff",
    `Date: ${new Date().toUTCString()}`,
    "Connection: close",
  ]
  socket.end(`${head.join("\r\n")}\r\n\r\n${req.method === "HEAD" ? "" : BODY}`)
}

/** For `target`: by default every HTTP server of this process, because Next.js creates its own. */
export function closeUpgrades(target = http.Server.prototype) {
  const emit = target.emit
  /** The latest answer on each connection. */
  const latest = new WeakMap()
  target.emit = function (event, ...args) {
    if (event === "request") latest.set(args[0].socket, args[1])
    if (event !== "upgrade") return Reflect.apply(emit, this, [event, ...args])

    const [req, socket] = args
    socket.on("error", () => {}) // Node.js has taken its own listener off
    const before = latest.get(socket)
    if (!before || before.writableFinished) refuse(req, socket)
    else {
      // The answers keep their order. Node.js no longer tells the earlier one when it can go on.
      cutAfter(WAIT_MS, socket)
      socket.on("drain", () => before.emit("drain"))
      before.once("close", () => refuse(req, socket))
    }
    return true
  }
}
