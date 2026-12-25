// Writes a synthetic gideon log (documentation IPs only) in chunks, so the generator stays small.
import { once } from "node:events"
import { createWriteStream } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"

const DAY = 86400_000
const NETS = ["192.0.2", "198.51.100", "203.0.113"]
const USERS = ["root", "admin", "ubuntu", "test", "oracle", "postgres"]

/** One log line without its newline: mostly SSH login attempts, some sessions and HTTP requests. */
export function syntheticLine(i: number, at: number): string {
  const ip = `${NETS[i % 3]}.${1 + ((i * 7) % 254)}`
  const port = String(30000 + (i % 30000))
  const time = new Date(at).toISOString().replace(/\.\d+Z$/, "Z")
  const kind = i % 20
  const event: Record<string, unknown> = {
    DateTime: time, RemoteAddr: `${ip}:${port}`, Protocol: "SSH", Command: "", CommandOutput: "", Status: "Stateless",
    Msg: "New SSH Login Attempt", ID: `synthetic-${i}`, Environ: "", User: USERS[i % USERS.length], Password: `example-password-${i}`,
    Client: "SSH-2.0-Go", Headers: "", HeadersMap: null, Cookies: "", UserAgent: "", HostHTTPRequest: "", Body: "", HTTPMethod: "",
    RequestURI: "", Description: "SSH interactive", SourceIp: ip, SourcePort: port, TLSServerName: "", Handler: "",
  }
  if (kind === 18) {
    Object.assign(event, { Status: "Interaction", Msg: "New SSH Terminal Session", ID: `session-${Math.floor(i / 200)}`, Command: `uname -a # ${i}`, CommandOutput: "Linux example ".repeat(10) })
  } else if (kind === 19) {
    Object.assign(event, {
      Protocol: "HTTP", Msg: "HTTP New request", User: "", Password: "", Client: "", HTTPMethod: "GET", RequestURI: `/example/${i % 500}`,
      UserAgent: "example-agent/1.0", Description: "HTTP example", Headers: "[Key: Accept, values: */*],", HeadersMap: { Accept: ["*/*"], "User-Agent": ["example-agent/1.0"] },
    })
  }
  return JSON.stringify({ event, level: "info", msg: "New Event", status: event.Status, time })
}

/** The most sessions a log can make: HTTP requests that each have a SessionID of their own, half of them from one IP. */
export function manySessionsLine(i: number, at: number): string {
  const line = JSON.parse(syntheticLine(i * 20 + 19, at))
  Object.assign(line.event, { ID: `synthetic-${i}`, SessionID: i.toString(16).padStart(16, "0"), Stage: "" }, i % 2 ? {} : { SourceIp: "192.0.2.1" })
  return JSON.stringify(line)
}

/** At least `bytes` of log ending at `now`, spread evenly over `days`. Returns its size and line count. */
export async function writeSyntheticLog(file: string, bytes: number, { days = 5, now = Date.now(), line = syntheticLine } = {}) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const lines = Math.ceil(bytes / (line(0, now).length + 1)) + 1
  const out = createWriteStream(file)
  const BATCH = 500
  for (let i = 0; i < lines; i += BATCH) {
    let chunk = ""
    for (let j = i; j < Math.min(lines, i + BATCH); j++) chunk += line(j, now - Math.floor(((lines - 1 - j) / lines) * days * DAY)) + "\n"
    if (!out.write(chunk)) await once(out, "drain")
  }
  out.end()
  await once(out, "finish")
  return { size: (await fs.stat(file)).size, lines }
}
