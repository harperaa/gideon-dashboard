import fs from "node:fs/promises"
import { connection, NextResponse } from "next/server"
import { st } from "@/lib/server/lang"
import { gideonEnv } from "@/lib/server/paths"

/**
 * Restart is requested by touching a trigger file; a host-side watcher (see
 * deploy/gideon-restart.path) recreates the gideon container. This keeps
 * the Docker socket out of the internet-facing dashboard container.
 */
const TRIGGER = gideonEnv("RESTART_TRIGGER")

export async function GET() {
  await connection()
  const at = TRIGGER ? await fs.readFile(TRIGGER, "utf8").catch(() => null) : null
  return NextResponse.json({ available: !!TRIGGER, requestedAt: at?.trim() || null })
}

export async function POST() {
  if (!TRIGGER) return NextResponse.json({ error: st("未配置 GIDEON_RESTART_TRIGGER") }, { status: 400 })
  const at = new Date().toISOString()
  await fs.writeFile(TRIGGER, at + "\n")
  return NextResponse.json({ ok: true, requestedAt: at })
}
