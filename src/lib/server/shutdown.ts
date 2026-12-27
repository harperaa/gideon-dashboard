// How the server ends on SIGTERM and SIGINT. scripts/serve.mjs receives the signals and turns
// off Next.js's own handler (NEXT_MANUAL_SIG_HANDLE), which waits for every open connection
// without a limit: a live feed never ends by itself, and a client that keeps polling over one
// connection is answered on and on.
//
// Here, live feeds are ended and other requests get a moment to finish. Only writes are waited
// for: everything that changes files runs inside writing().
import { subscribe } from "node:diagnostics_channel"
import type { Server, ServerResponse } from "node:http"
import type { Socket } from "node:net"

/** For requests that don't write, and for the answer to one that did. */
const GRACE_MS = 1000
/** After that, for file reads and name lookups that are still running. */
const THREADS_MS = 1000
/** For everything. Docker kills the process after 10 s. */
const LIMIT_MS = 8000
const CHECK_MS = 20

type Signal = "SIGTERM" | "SIGINT"
/** What scripts/serve.mjs calls. */
const STOP = Symbol.for("gideon-dashboard.stop")

// On globalThis, because route handlers can be bundled separately.
const g = globalThis as unknown as {
  __shutdown?: {
    stopping: boolean
    writes: number
    onStop: Set<() => void>
    servers: Set<Server>
    /** Unfinished answers, by connection. */
    open: Map<Socket, Set<ServerResponse>>
  }
  [STOP]?: (signal: Signal) => void
}
const state = (g.__shutdown ??= { stopping: false, writes: 0, onStop: new Set(), servers: new Set(), open: new Map() })

/** Whether the server is ending: nothing new should be started. */
export const isStopping = () => state.stopping

/** Runs `work`, which changes files. The server doesn't end before it is done, unless it takes too long. */
export async function writing<T>(work: () => Promise<T>): Promise<T> {
  state.writes++
  try {
    return await work()
  } finally {
    state.writes--
  }
}

/** Calls `fn` when the server ends, or now if it already does. Returns the function that forgets it. */
export function onStop(fn: () => void): () => void {
  if (state.stopping) fn()
  else state.onStop.add(fn)
  return () => void state.onStop.delete(fn)
}

/** File operations and name lookups run in threads, and process.exit() waits for those. */
const threadsBusy = () => process.getActiveResourcesInfo().some((r) => /^(FSReq|GetAddrInfo)/.test(r))

function exit(code: number) {
  if (threadsBusy()) {
    process.kill(process.pid, "SIGKILL")
    process.abort() // PID 1 can't kill itself
  }
  process.exit(code)
}

/** The client must not send another request over this connection. */
function lastAnswer(res: ServerResponse) {
  if (!res.headersSent) res.setHeader("Connection", "close")
}

function stop(signal: Signal) {
  if (state.stopping) return exit(signal === "SIGINT" ? 130 : 143)
  state.stopping = true
  const started = performance.now()
  for (const server of state.servers) server.close() // idle connections too
  for (const answers of state.open.values()) answers.forEach(lastAnswer)
  for (const fn of state.onStop) {
    try {
      fn()
    } catch (e) {
      console.error("shutdown:", (e as Error).message)
    }
  }

  let lastWrite = started
  setInterval(() => {
    const now = performance.now()
    if (now - started >= LIMIT_MS) {
      console.error(`shutdown: ${state.writes} unfinished write(s) after ${LIMIT_MS / 1000} s; exiting anyway`)
      return exit(1)
    }
    if (state.writes) {
      lastWrite = now
      return
    }
    const waited = now - lastWrite
    const answered = ![...state.open.values()].some((a) => a.size)
    // A read that is still running gets time to end: only one that is stuck is worth a forced exit.
    if (threadsBusy() ? waited >= GRACE_MS + THREADS_MS : answered || waited >= GRACE_MS) exit(0)
  }, CHECK_MS)
}

/** Before the first request. Does nothing unless scripts/serve.mjs left the signals to it. */
export function installShutdown() {
  if (!process.env.NEXT_MANUAL_SIG_HANDLE || g[STOP]) return
  g[STOP] = stop
  // Next.js doesn't hand out its server. This tells of each request, and of the server it came to.
  subscribe("http.server.request.start", (message) => {
    const { server, socket, response } = message as { server: Server; socket: Socket; response: ServerResponse }
    state.servers.add(server)
    const answers = state.open.get(socket) ?? new Set<ServerResponse>()
    if (!state.open.has(socket)) {
      state.open.set(socket, answers)
      socket.once("close", () => state.open.delete(socket))
    }
    answers.add(response)
    response.once("close", () => answers.delete(response))
    if (state.stopping) {
      if (server.listening) server.close()
      lastAnswer(response)
    }
  })
}
