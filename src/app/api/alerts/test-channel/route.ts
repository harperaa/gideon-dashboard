import { NextRequest, NextResponse } from "@/lib/server/response"
import type { Channel } from "@/lib/alerts/types"
import { send } from "@/lib/server/alerts/notify"
import { readAlertsConfig } from "@/lib/server/alerts/store"
import { unmaskChannel } from "@/lib/server/alerts/view"
import { guardOrigin } from "@/lib/server/guard"
import { st } from "@/lib/server/lang"
import { errorText } from "@/lib/server/mask"

/** Sends a sample notification to an (unsaved) channel. What is masked in it is taken from the saved one. */
export async function POST(req: NextRequest) {
  const denied = guardOrigin(req)
  if (denied) return denied
  const used = new Map<string, string>()
  let channel: Channel
  try {
    channel = unmaskChannel(await req.json(), (await readAlertsConfig()).channels, used)
  } catch (e) {
    return NextResponse.json({ ok: false, error: errorText(e, used) }, { status: 400 })
  }
  if (!channel.url || !/^https?:\/\//.test(channel.url)) {
    return NextResponse.json({ ok: false, error: st("URL 无效") }, { status: 400 })
  }
  const now = new Date()
  const result = await send(channel, {
    test: true,
    at: now,
    rule: {
      id: "test",
      name: st("测试告警"),
      enabled: true,
      severity: "warning",
      conditions: [{ field: "Protocol", op: "eq", value: "SSH" }],
      window: "5m",
      thresholdOp: "gte",
      threshold: 1,
      groupBy: "SourceIp",
      intervalSeconds: 60,
      cooldownMinutes: 30,
      channels: [],
    },
    firing: [{ key: "203.0.113.7", count: 3 }],
    samples: [
      {
        DateTime: now.toISOString().replace(/\.\d+Z$/, "Z"),
        Protocol: "SSH",
        SourceIp: "203.0.113.7",
        User: "root",
        Password: "123456",
        Msg: "New SSH Login Attempt",
      } as never,
    ],
  })
  const view = { ...result, channelName: errorText(result.channelName, used), ...(result.error && { error: errorText(result.error, used) }) }
  return NextResponse.json(view, { status: result.ok ? 200 : 502 })
}
