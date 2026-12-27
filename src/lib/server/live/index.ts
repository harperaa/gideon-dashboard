import type { LiveEvent } from "@/lib/live"
import { loadGeo } from "../geo"
import { annotateKinds, llmServiceDescriptions } from "../kinds"
import { onStop } from "../shutdown"
import { LiveUpstream } from "./upstream"

export { liveConfig } from "./upstream"

/** Before fan-out: the protocol kind (SSH-LLM, …) and the source IP's location, from the IP alone. */
export async function prepareLiveEvent(e: Pick<LiveEvent, "event" | "extra">): Promise<LiveEvent> {
  annotateKinds([e.event], await llmServiceDescriptions())
  const g = (await loadGeo())?.get(e.event.SourceIp)
  if (!g) return e
  return { ...e, geo: { country: g.country, countryName: g.countryName, lat: g.lat, lon: g.lon, asn: g.asn } }
}

const g = globalThis as unknown as { __liveUpstream?: LiveUpstream }

/** The process-wide upstream connection (one per dashboard process, shared by every browser). */
export function liveUpstream(): LiveUpstream {
  if (!g.__liveUpstream) {
    const upstream = (g.__liveUpstream = new LiveUpstream({ prepare: prepareLiveEvent }))
    onStop(() => upstream.stop())
  }
  return g.__liveUpstream
}
