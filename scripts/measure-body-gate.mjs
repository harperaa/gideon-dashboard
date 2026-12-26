#!/usr/bin/env node
// Measures what a large request body costs the production server before and after login
// (node built-ins only). Run `pnpm build` first; takes about 20 seconds.
//
//   node scripts/measure-body-gate.mjs
//
// It starts `next start` on a free loopback port with a throwaway login, then sends:
//   slow   one body, a piece at a time: when does the answer come, and after how many bytes?
//   held   many bodies at once, each complete except for its last byte: how far does memory grow?
import { execFileSync, spawn } from "node:child_process"
import http from "node:http"
import net from "node:net"
import path from "node:path"

const ROOT = path.resolve(import.meta.dirname, "..")
const MIB = 1024 * 1024
const SIZE = 9 * MIB
const HELD = 30
const HOLD_MS = 2500
const PIECE = Buffer.alloc(256 * 1024, 0x61)
const LOGIN = { user: "measure", pass: "throwaway" }
const basic = (user, pass) => `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const port = await new Promise((resolve) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => {
    const { port } = s.address()
    s.close(() => resolve(port))
  })
})
const server = spawn(process.execPath, [path.join(ROOT, "node_modules/next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)], {
  cwd: ROOT,
  env: {
    ...process.env,
    NODE_ENV: "production",
    DASHBOARD_USER: LOGIN.user,
    DASHBOARD_PASSWORD: LOGIN.pass,
    GIDEON_DIR: path.join(ROOT, "node_modules/.no-gideon"),
    GIDEON_LOKI_URL: "",
    GIDEON_UPLOAD_URL: "", // the upload route then answers 404 after the login check
    ALERTS_DISABLED: "true",
  },
  stdio: ["ignore", "ignore", "inherit"],
})
process.on("exit", () => server.kill("SIGKILL"))

const rss = () => Number(execFileSync("ps", ["-o", "rss=", "-p", String(server.pid)], { encoding: "utf8" })) / 1024

function get(headers = {}) {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: "/api/artifacts/upload", headers, agent: false }, (res) => res.resume().on("end", () => resolve(res.statusCode))).on("error", reject)
  })
}

/** Sends `bytes` of a SIZE body, pausing after each piece. Resolves on the answer, or null when none came. */
function post(authorization, { bytes = SIZE, pauseMs = 0, waitMs = 10_000 }) {
  return new Promise((resolve) => {
    const start = performance.now()
    let sent = 0
    let done = false
    const finish = (status) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({ status, ms: Math.round(performance.now() - start), sentMiB: +(sent / MIB).toFixed(2) })
      req.destroy()
    }
    const req = http.request({
      host: "127.0.0.1", port, method: "POST", path: "/api/artifacts/upload", agent: false,
      headers: { "content-type": "application/octet-stream", "content-length": SIZE, origin: `http://127.0.0.1:${port}`, ...(authorization ? { authorization } : {}) },
    }, (res) => finish(res.statusCode))
    const timer = setTimeout(() => finish(null), waitMs)
    req.on("error", (e) => finish(e.code))
    void (async () => {
      while (!done && sent < bytes) {
        const piece = PIECE.subarray(0, Math.min(PIECE.length, bytes - sent))
        req.write(piece)
        sent += piece.length
        await sleep(pauseMs)
      }
    })()
  })
}

async function held(authorization) {
  const before = rss()
  let peak = before
  const sampler = setInterval(() => (peak = Math.max(peak, rss())), 100)
  const results = await Promise.all(Array.from({ length: HELD }, () => post(authorization, { bytes: SIZE - 1, waitMs: HOLD_MS })))
  clearInterval(sampler)
  const answers = {}
  for (const r of results) answers[r.status ?? "none"] = (answers[r.status ?? "none"] ?? 0) + 1
  await sleep(500)
  return { answers, rssBeforeMiB: Math.round(before), rssPeakMiB: Math.round(peak), growthMiB: Math.round(peak - before) }
}

for (let i = 0; ; i++) {
  if (await get().then(() => true, () => false)) break
  if (i > 150 || server.exitCode !== null) throw new Error("the server did not start; run `pnpm build` first")
  await sleep(200)
}
// Warm up, so that loading code is not counted as growth.
for (let i = 0; i < 20; i++) await get(i % 2 ? { authorization: basic(LOGIN.user, LOGIN.pass) } : {})

const slow = { pauseMs: 80 } // about 3 seconds for the whole body
console.log(`body ${SIZE / MIB} MiB, ${HELD} at once for "held"`)
console.log("slow, no login     ", await post(null, slow))
console.log("slow, wrong login  ", await post(basic(LOGIN.user, "wrong"), slow))
console.log("slow, right login  ", await post(basic(LOGIN.user, LOGIN.pass), slow))
console.log("held, no login     ", await held(null))
console.log("held, wrong login  ", await held(basic(LOGIN.user, "wrong")))
process.exit(0)
