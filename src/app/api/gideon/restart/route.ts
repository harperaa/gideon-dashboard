import fs from "node:fs/promises"
import { connection, NextResponse } from "@/lib/server/response"
import { guardOrigin } from "@/lib/server/guard"
import { st } from "@/lib/server/lang"
import { gideonEnv } from "@/lib/server/paths"
import { writing } from "@/lib/server/shutdown"
import { logPosition, startedSince } from "@/lib/server/started"

/**
 * Restart is requested by touching a trigger file; a host-side watcher (see
 * deploy/gideon-restart.path) recreates the gideon container. This keeps
 * the Docker socket out of the internet-facing dashboard container.
 */
const TRIGGER = gideonEnv("RESTART_TRIGGER")

/** With ?since=<log of the POST's answer>, also whether gideon has started since then. */
export async function GET(req: Request) {
  await connection()
  const since = new URL(req.url).searchParams.get("since")
  const at = TRIGGER ? await fs.readFile(TRIGGER, "utf8").catch(() => null) : null
  return NextResponse.json({
    available: !!TRIGGER,
    requestedAt: at?.trim() || null,
    ...(since && { started: await startedSince(since) }),
  })
}

export async function POST(req: Request) {
  const denied = guardOrigin(req, { json: false }) // no body
  if (denied) return denied
  if (!TRIGGER) return NextResponse.json({ error: st("未配置 GIDEON_RESTART_TRIGGER") }, { status: 400 })
  const log = await logPosition()
  const at = new Date().toISOString()
  try {
    await writing(() => fs.writeFile(TRIGGER, at + "\n"))
  } catch (e) {
    return NextResponse.json({ error: st("无法写入重启触发文件（{code}）", { code: (e as NodeJS.ErrnoException).code ?? "?" }) }, { status: 500 })
  }
  return NextResponse.json({ ok: true, requestedAt: at, log })
}
