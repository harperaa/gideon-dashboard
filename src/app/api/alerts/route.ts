import { connection, NextRequest, NextResponse } from "@/lib/server/response"
import type { AlertsConfig } from "@/lib/alerts/types"
import { validateRule } from "@/lib/server/alerts/evaluate"
import { readAlertsConfig, writeAlertsConfig } from "@/lib/server/alerts/store"
import { alertsView, unmaskAlerts } from "@/lib/server/alerts/view"
import { guardOrigin } from "@/lib/server/guard"
import { st } from "@/lib/server/lang"
import { errorText } from "@/lib/server/mask"

export async function GET() {
  await connection()
  return NextResponse.json(alertsView(await readAlertsConfig()))
}

export async function PUT(req: NextRequest) {
  const denied = guardOrigin(req)
  if (denied) return denied
  const used = new Map<string, string>()
  try {
    const body = unmaskAlerts((await req.json()) as AlertsConfig, await readAlertsConfig(), used)
    for (const r of body.rules) {
      const err = validateRule(r)
      if (err) throw new Error(st("规则「{name}」：{error}", { name: r.name, error: err }))
    }
    return NextResponse.json(alertsView(await writeAlertsConfig(body)))
  } catch (e) {
    return NextResponse.json({ error: errorText(e, used) }, { status: 400 })
  }
}
