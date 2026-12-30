"use client"

import type { ReactNode } from "react"
import { ArrowUpRightIcon } from "lucide-react"
import { Section } from "@/components/drill/parts"
import { useLocale, useT } from "@/components/i18n"
import { Printable } from "@/components/printable"
import { Badge } from "@/components/ui/badge"
import { useLookedUp } from "@/components/use-looked-up"
import { relTime } from "@/lib/format"
import type { Pulses, PulsesByIp, WithPulses } from "@/lib/otx"

/** The counts of the addresses on a page. */
export const usePulses = (given: PulsesByIp | undefined, detail = false) =>
  useLookedUp<Pulses>(given, {
    urlOf: (ips) => `/api/otx/counts?${new URLSearchParams({ ips: ips.join(","), ...(detail && { detail: "1" }) })}`,
    foundIn: (answer) => (answer as WithPulses).otx,
    isMissing: (p) => p.count === null && p.at === undefined,
  })

function useTexts(p: Pulses) {
  const t = useT()
  const locale = useLocale()
  const age = p.at === undefined ? "" : relTime(p.at, locale)
  const about = t(p.old ? "包含此 IP 的 OTX 脉冲数，查询于{age}；目前无法重新查询" : "包含此 IP 的 OTX 脉冲数，查询于{age}", { age })
  return {
    count: p.count === null ? "–" : `${p.atMost ? "≤ " : ""}${p.count.toLocaleString(locale)}`,
    age,
    title:
      p.count !== null
        ? [about, p.atMost && t("最多为此数：其中可能有自己共享的脉冲。")].filter(Boolean).join(" ")
        : p.at === undefined ? t("尚未在 OTX 查询此 IP") : t("OTX 没有给出有效的脉冲数（{age}）", { age }),
  }
}

function Flags({ pulses }: { pulses: Pulses }) {
  const t = useT()
  return (
    <>
      {pulses.falsePositive && <Badge variant="outline" className="text-[10px]">{t("已知误报")}</Badge>}
      {pulses.whitelisted && <Badge variant="outline" className="text-[10px]">{t("在白名单中")}</Badge>}
    </>
  )
}

/** A count that opens the address's page at OTX, and not the row or panel that it is in. */
function PageLink({ page, count, title, children }: { page: string; count: string; title: string; children: ReactNode }) {
  const t = useT()
  return (
    <a
      href={page}
      target="_blank"
      rel="noopener noreferrer"
      title={title}
      aria-label={t("OTX {count}：在 OTX 中打开，新标签页", { count })}
      className="underline decoration-dotted underline-offset-2 hover:text-foreground hover:decoration-solid"
      onClick={(e) => e.stopPropagation()}
    >
      {children}
    </a>
  )
}

/** Beside a source IP: in how many OTX pulses it is. Nothing for one that is masked or not public. */
export function PulseCount({ pulses }: { pulses: Pulses | undefined }) {
  if (!pulses) return null
  return <Shown pulses={pulses} />
}
function Shown({ pulses }: { pulses: Pulses }) {
  const { count, age, title } = useTexts(pulses)
  const shown = pulses.old ? `${count} (${age})` : count
  return (
    <span data-slot="otx" className="inline-flex flex-wrap items-center gap-1 font-sans text-[11px] whitespace-nowrap text-muted-foreground tabular-nums" title={title}>
      {pulses.page ? (
        <PageLink page={pulses.page} count={shown} title={title}>OTX {shown}</PageLink>
      ) : (
        <>
          <span aria-hidden>OTX {shown}</span>
          <span className="sr-only">OTX {count}: {title}</span>
        </>
      )}
      <Flags pulses={pulses} />
    </span>
  )
}

/** The same for one address, with the names of some pulses. Anyone can write those. */
export function PulseSection({ pulses }: { pulses: Pulses | undefined }) {
  if (!pulses) return null
  return <Details pulses={pulses} />
}
function Details({ pulses }: { pulses: Pulses }) {
  const t = useT()
  const { count, title } = useTexts(pulses)
  const names = pulses.names ?? []
  return (
    <Section
      title="AlienVault OTX"
      action={pulses.page && (
        <a href={pulses.page} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs underline-offset-4 hover:underline">
          {t("在 OTX 中打开")} <ArrowUpRightIcon className="size-3" aria-hidden />
        </a>
      )}
    >
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium tabular-nums">{t("OTX 脉冲")}: {pulses.page ? <PageLink page={pulses.page} count={count} title={title}>{count}</PageLink> : count}</span>
        <Flags pulses={pulses} />
      </div>
      <p className="text-xs text-muted-foreground">{title}</p>
      {names.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-xs break-words">
          {names.map((name, i) => <li key={i}><Printable text={name} /></li>)}
          {pulses.count! > names.length && <li className="list-none text-muted-foreground">{t("还有 {n} 个", { n: pulses.count! - names.length })}</li>}
        </ul>
      )}
    </Section>
  )
}
