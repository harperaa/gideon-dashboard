import { connection, NextRequest, NextResponse } from "next/server"
import type { AlertsConfig } from "@/lib/alerts/types"
import { ruleStatuses } from "@/lib/server/alerts/engine"
import { validateRule } from "@/lib/server/alerts/evaluate"
import { readAlertsConfig, writeAlertsConfig } from "@/lib/server/alerts/store"
import { guardOrigin } from "@/lib/server/guard"
import { st } from "@/lib/server/lang"

export async function GET() {
  await connection()
  return NextResponse.json({ ...(await readAlertsConfig()), status: ruleStatuses() })
}

export async function PUT(req: NextRequest) {
  const denied = guardOrigin(req)
  if (denied) return denied
  try {
    const body = (await req.json()) as AlertsConfig
    for (const r of body.rules ?? []) {
      const err = validateRule(r)
      if (err) throw new Error(st("规则「{name}」：{error}", { name: r.name, error: err }))
    }
    const saved = await writeAlertsConfig(body)
    return NextResponse.json({ ...saved, status: ruleStatuses() })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 })
  }
}
