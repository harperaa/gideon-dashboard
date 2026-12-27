// What the /api/threads routes share.
import { NextResponse } from "next/server"
import { parseThreadFilter, type ThreadFilter, type ThreadsOff } from "@/lib/threads/types"
import { LOKI_URL } from "./loki"
import { withServiceName } from "./service-param"

export const pageParams = (sp: URLSearchParams) => ({
  cursor: sp.get("cursor"),
  limit: Math.min(200, Math.max(10, Math.floor(Number(sp.get("pageSize") ?? 25)) || 25)),
})

/** Threads need the whole log in memory, so with Loki the answer only says that. */
export async function threadAnswer(make: () => Promise<object>) {
  if (LOKI_URL) return NextResponse.json({ unavailable: "loki" } satisfies ThreadsOff)
  try {
    return NextResponse.json(await make())
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 })
  }
}

/** The filter of a request; `service` can be a file name. */
export const threadFilter = async (sp: URLSearchParams) => parseThreadFilter(await withServiceName(sp))

/** For the routes about one attacker. */
export function attackerAnswer(sp: URLSearchParams, make: (f: ThreadFilter & { ip: string }) => Promise<object>) {
  const { ip } = parseThreadFilter(sp)
  if (!ip) return NextResponse.json({ error: "ip required" }, { status: 400 })
  return threadAnswer(async () => make({ ...(await threadFilter(sp)), ip }))
}
