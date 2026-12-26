"use client"

import { useState } from "react"
import { CheckIcon, CopyIcon } from "lucide-react"
import { Printable } from "@/components/printable"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useT } from "@/components/i18n"
import { artifactSize, type Artifact } from "@/lib/artifacts"
import { printable } from "@/lib/printable"
import { cn } from "cn"

// Captured files and download URLs. Everything here is attacker-influenced, so it is
// rendered as escaped text only: no links, not even to hash lookup sites.

/** Copies a value; `name` says what it is, e.g. "SHA256". */
export function CopyButton({ value, name }: { value: string; name: string }) {
  const t = useT()
  const [copied, setCopied] = useState(false)
  const copy = async (ev: React.MouseEvent) => {
    ev.stopPropagation() // table rows open the event on click
    try {
      await navigator.clipboard.writeText(value)
    } catch {
      return // no clipboard access (e.g. plain http): don't claim it was copied
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  const label = copied ? t("已复制") : t("复制 {name}", { name })
  return (
    <Button type="button" variant="ghost" size="icon-xs" onClick={copy} aria-label={label} title={label} className="shrink-0">
      {copied ? <CheckIcon /> : <CopyIcon />}
    </Button>
  )
}

/** Truncated / stored state; nothing for a state gideon didn't report. */
export function ArtifactFlags({ artifact }: { artifact: Artifact }) {
  const t = useT()
  return (
    <>
      {artifact.truncated && <Badge variant="destructive" className="text-[11px]">{t("已截断")}</Badge>}
      {artifact.stored !== null && (
        <Badge variant="outline" className="text-[11px]">{artifact.stored ? t("文件已存档") : t("文件未存档")}</Badge>
      )}
    </>
  )
}

function Row({ name, value, copy }: { name: string; value: string; copy?: boolean }) {
  return (
    <div className="flex items-start gap-2">
      <dt className="w-20 shrink-0 font-mono text-[11px] leading-6 break-all text-muted-foreground">
        <Printable text={name} />
      </dt>
      <dd className="min-w-0 flex-1 font-mono text-xs leading-6 break-all">
        <Printable text={value} />
      </dd>
      {copy && <CopyButton value={value} name={name} />}
    </div>
  )
}

/** One captured file: what it is and its hashes (`compact`: only the SHA256). */
export function ArtifactCard({ artifact: a, compact = false, header, className }: { artifact: Artifact; compact?: boolean; header?: React.ReactNode; className?: string }) {
  return (
    <div data-slot="artifact" className={cn("space-y-1 rounded-lg border bg-muted/30 px-3 py-2", className)}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        {header}
        {a.mimeType && (
          <span className="font-mono break-all">
            <Printable text={a.mimeType} />
          </span>
        )}
        {a.size !== null && (
          <span className="tabular-nums text-muted-foreground" title={`${a.size} B`}>
            {artifactSize(a.size)}
          </span>
        )}
        {a.source && (
          <Badge variant="secondary" className="font-mono text-[11px]">
            <Printable text={a.source} />
          </Badge>
        )}
        <ArtifactFlags artifact={a} />
      </div>
      <dl>
        {a.sha256 && <Row name="SHA256" value={a.sha256} copy />}
        {!compact && a.sha1 && <Row name="SHA1" value={a.sha1} copy />}
        {!compact && a.md5 && <Row name="MD5" value={a.md5} copy />}
        {!compact && a.ssdeep && <Row name="SSDeep" value={a.ssdeep} copy />}
        {!compact && a.other.map(([k, v]) => <Row key={k} name={k} value={v} />)}
      </dl>
    </div>
  )
}

/** SHA256 cut short for a table cell, whole in the tooltip and the copy button. */
export function ShortHash({ value }: { value: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span className="font-mono text-xs" title={printable(value)}>
        <Printable text={value.length > 16 ? `${value.slice(0, 16)}…` : value} />
      </span>
      <CopyButton value={value} name="SHA256" />
    </span>
  )
}

/** Download URLs found in a command, as plain text that can't be clicked. */
export function ArtifactUrlList({ urls, className }: { urls: string[]; className?: string }) {
  if (!urls.length) return null
  return (
    <ul data-slot="artifact-urls" className={cn("space-y-1", className)}>
      {urls.map((u, i) => (
        <li key={i} className="rounded-md border bg-muted/30 px-2 py-1 font-mono text-xs break-all">
          <Printable text={u} />
        </li>
      ))}
    </ul>
  )
}
