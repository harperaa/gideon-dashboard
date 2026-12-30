import { createServer, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { LiveState } from "@/lib/live"
import { LiveUpstream, type UpstreamOptions } from "@/lib/server/live/upstream"

// The upstream connection with the real fetch against a real local server: is it really closed?
// Node 22's fetch holds the request behind our abort signal only weakly, so after a garbage
// collection abort() alone closes nothing. Node 24's doesn't lose it: there these tests pass
// with the abort alone too. CI runs Node 22. Every step waits for what it needs.

// gc() for this file only, without a flag for the whole test run.
setFlagsFromString("--expose-gc")
const gc = runInNewContext("gc") as () => void
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function collect() {
  for (let i = 0; i < 3; i++) {
    gc()
    await sleep(5)
  }
}

async function until(what: string, ok: () => boolean) {
  const end = Date.now() + 5000
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await sleep(5)
  }
}

/** Like gideon's stream: a heartbeat, and a client counts as open until its connection closes. */
async function startGideon() {
  const open = new Map<ServerResponse, ReturnType<typeof setInterval>>()
  const held: ServerResponse[] = []
  const g = { requests: 0, hold: false, url: "", open, held, answer, silence, end, send, close }
  function answer(res: ServerResponse) {
    if (res.destroyed) return
    res.writeHead(200, { "Content-Type": "text/event-stream" })
    res.write(": hello\n\n")
    open.set(res, setInterval(() => res.write(": keepalive\n\n"), 20))
  }
  function silence() {
    for (const t of open.values()) clearInterval(t)
  }
  function end() {
    for (const res of open.keys()) res.end()
  }
  function send(command: string) {
    const event = { Protocol: "SSH", DateTime: "2026-01-02T03:04:05Z", SourceIp: "192.0.2.5", Command: command }
    for (const res of open.keys()) res.write(`data: ${JSON.stringify({ level: "info", msg: "New Event", event })}\n\n`)
  }
  const server = createServer((_req, res) => {
    g.requests++
    res.on("close", () => {
      clearInterval(open.get(res))
      open.delete(res)
    })
    if (g.hold) held.push(res)
    else answer(res)
  })
  function close() {
    const closed = new Promise((r) => server.close(r))
    server.closeAllConnections()
    return closed
  }
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  g.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/events`
  return g
}

let gideon: Awaited<ReturnType<typeof startGideon>>
let up: LiveUpstream
let states: LiveState[]
let commands: (string | undefined)[]

function setup(opts: Partial<UpstreamOptions> = {}) {
  const config = { url: gideon.url, token: "test-token", label: "test" }
  up = new LiveUpstream({ config: () => ({ ok: true, config }), log: () => {}, random: () => 0, baseBackoffMs: 20, idleCloseMs: 1, ...opts })
}
const subscribe = () => up.subscribe({ event: (e) => commands.push(e.event.Command as string | undefined), status: (s) => states.push(s.state) })
const connected = (requests: number) =>
  until(`connection ${requests} open`, () => gideon.requests >= requests && gideon.open.size > 0 && up.status().state === "connected")
const openStreams = (n: number) => until(`${n} open stream(s)`, () => gideon.open.size === n)

beforeEach(async () => {
  gideon = await startGideon()
  states = []
  commands = []
})
afterEach(async () => {
  up.stop()
  await gideon.close()
})

describe("LiveUpstream's connection, after a garbage collection", { timeout: 30_000 }, () => {
  it("(the collection really happens)", async () => {
    setup()
    const ref = (() => new WeakRef({ big: new Array(1000).fill(0) }))()
    await collect()
    expect(ref.deref()).toBeUndefined()
  })

  it("closes each time the last browser leaves", async () => {
    setup()
    for (let i = 1; i <= 10; i++) {
      const leave = subscribe()
      await connected(i)
      await collect()
      leave()
      await openStreams(0)
    }
    expect(gideon.requests).toBe(10)
  })

  it("leaves one stream when a browser comes right after a stop, and passes an event on once", async () => {
    setup()
    let leave = subscribe()
    for (let i = 1; i <= 3; i++) {
      await connected(i)
      await collect()
      up.stop()
      leave()
      leave = subscribe()
    }
    await connected(4)
    gideon.send("one")
    await until("the event", () => commands.length > 0)
    // Time for a stream that was not closed to pass it on as well.
    await sleep(50)
    expect(commands).toEqual(["one"])
    await openStreams(1)
  })

  it("closes a silent connection and opens a new one", async () => {
    setup({ heartbeatMs: 1000 })
    subscribe()
    await connected(1)
    await collect()
    gideon.silence()
    await until("a second request", () => gideon.requests >= 2)
    expect(states).toContain("reconnecting")
    await connected(2)
    await openStreams(1)
  })

  it("opens a new connection when gideon ends the stream", async () => {
    setup()
    subscribe()
    for (let i = 1; i <= 3; i++) {
      await connected(i)
      await collect()
      gideon.end()
      await connected(i + 1)
      await openStreams(1)
    }
  })

  it("gives up on an answer that doesn't come, and closes it if it comes late", async () => {
    setup({ heartbeatMs: 1000 })
    gideon.hold = true
    subscribe()
    await until("the first request", () => gideon.held.length === 1)
    await collect()
    // First the silence limit gives up on it, then a stop().
    await until("the second request", () => gideon.held.length === 2)
    await collect()
    up.stop()
    gideon.hold = false
    subscribe()
    await connected(3)
    gideon.held.forEach(gideon.answer)
    await openStreams(1)
    expect(up.status().state).toBe("connected")
  })
})
