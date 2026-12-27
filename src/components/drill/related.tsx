"use client"

import { useMemo } from "react"
import { PlayIcon } from "lucide-react"
import { ArtifactCard } from "@/components/artifacts"
import { ItemActions } from "@/components/notebook/star-toggle"
import { eventItem } from "@/lib/notebook/items"
import { Printable } from "@/components/printable"
import { ProtocolBadge } from "@/components/protocol-badge"
import { Button } from "@/components/ui/button"
import { useT } from "@/components/i18n"
import { useLiveEvents } from "@/components/live"
import { isAnnotation } from "@/lib/analysis"
import { artifactOf } from "@/lib/artifacts"
import { eventSummary } from "@/lib/event-sort"
import { useApi } from "@/lib/fetcher"
import { kindOf } from "@/lib/protocols"
import type { GideonEvent } from "@/lib/types"
import { useDrill } from "./drill"
import { Section } from "./parts"

// A captured file is its own event, logged before or after the HTTP request or session
// event it belongs to; the shared ID joins them. The global search isn't applied here:
// it filters lists, and must not hide what belongs to the event already open.

const DAY = 86400_000

/** Events sharing this one's ID, looked up within a day of it (keeps the log-store query small). */
function joinQuery(e: GideonEvent, pageSize: number) {
  const at = Date.parse(e.DateTime)
  const sp = new URLSearchParams({ session: e.ID, range: "all", pageSize: String(pageSize) })
  if (Number.isFinite(at)) {
    sp.set("from", String(at - DAY))
    sp.set("to", String(at + DAY))
  }
  return sp
}

/** What a client did, as opposed to a file or an analysis logged about it. */
const isOwn = (e: GideonEvent) => !artifactOf(e) && !isAnnotation(e)

/** The other side of the join: an event's files, or the request / session a file or analysis is about. */
export function RelatedToEvent({ event }: { event: GideonEvent }) {
  if (!event.ID) return null
  return artifactOf(event) || isAnnotation(event) ? <Origin event={event} /> : <Files event={event} />
}

function LoadError({ error }: { error: string }) {
  const t = useT()
  return <p className="text-xs text-destructive">{t("加载失败：{error}", { error })}</p>
}

function Files({ event }: { event: GideonEvent }) {
  const t = useT()
  const { data, error, reload } = useApi<{ items: GideonEvent[] }>(`/api/artifacts?${joinQuery(event, 50)}`)
  useLiveEvents((e) => {
    if (e.event.ID === event.ID && artifactOf(e.event)) void reload()
  })
  const files = useMemo(() => (data?.items ?? []).flatMap((e) => ({ e, a: artifactOf(e)! })).filter((f) => f.a), [data])
  if (!files.length && !error) return null
  return (
    <Section title={t("捕获文件")}>
      {error && <LoadError error={error} />}
      {files.map(({ e, a }, i) => (
        <ArtifactCard key={`${a.sha256}-${i}`} artifact={a} event={e} />
      ))}
    </Section>
  )
}

function Origin({ event }: { event: GideonEvent }) {
  const t = useT()
  const drill = useDrill()
  const { data, error, reload } = useApi<{ items: GideonEvent[] }>(`/api/events?${joinQuery(event, 50)}`)
  useLiveEvents((e) => {
    if (e.event.ID === event.ID && isOwn(e.event)) void reload()
  })
  const others = (data?.items ?? []).filter(isOwn)
  const session = others.some((e) => e.Status === "Start" || e.Status === "Interaction" || e.Status === "End")
  if (!others.length && !error) return null
  return (
    <Section title={t("所属请求或会话")}>
      {error && <LoadError error={error} />}
      {session ? (
        <Button size="sm" variant="outline" onClick={() => drill.openSession(event.ID)}>
          <PlayIcon /> {t("会话回放")}
        </Button>
      ) : (
        others.slice(0, 5).map((e, i) => (
          <div key={i} className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => drill.openEvent(e)}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border px-3 py-2 text-left hover:bg-muted/50"
            >
              <ProtocolBadge protocol={kindOf(e)} />
              <span className="min-w-0 truncate font-mono text-xs">
                <Printable text={eventSummary(e, t)} />
              </span>
            </button>
            <ItemActions item={eventItem(e)} />
          </div>
        ))
      )}
    </Section>
  )
}
