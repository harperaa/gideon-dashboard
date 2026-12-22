"use client"

import { useState } from "react"
import { PlusIcon } from "lucide-react"
import { DecoyPackDialog } from "@/components/decoy-pack-dialog"
import { FtpEntryTitle } from "@/components/decoys/ftp-entry"
import { useT } from "@/components/i18n"
import { Printable } from "@/components/printable"
import { ProtocolBadge } from "@/components/protocol-badge"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import type { FtpFile } from "@/lib/decoys/content"
import type { DecoyInfo } from "@/lib/decoys/plan"
import { useApi } from "@/lib/fetcher"
import type { Command, ServiceConfig, ServiceFile } from "@/lib/types"

interface Props {
  services: ServiceFile[] | undefined
  onAdded: () => void
}

/** The bundled decoy pack, read-only: what each file listens on and what it answers. */
export function PackBrowser({ services, onAdded }: Props) {
  const t = useT()
  const { data, error } = useApi<{ decoys: DecoyInfo[] }>("/api/config/decoys")
  const [picked, setPicked] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const existing = new Set(services?.map((s) => s.file))
  const current = picked ?? data?.decoys[0]?.file ?? null

  if (error) return <p className="text-sm text-destructive">{t(error)}</p>
  if (!data) return <Skeleton className="h-96" />
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
      <ul aria-label={t("诱饵包")} className="max-h-72 divide-y overflow-y-auto rounded-lg border lg:sticky lg:top-20 lg:max-h-[calc(100vh-7rem)]">
        {data.decoys.map((d) => (
          <li key={d.file}>
            <button
              type="button"
              aria-pressed={d.file === current}
              onClick={() => setPicked(d.file)}
              className="grid w-full gap-1 px-3 py-2 text-left transition-colors hover:bg-muted/40 aria-pressed:bg-muted"
            >
              <span className="truncate text-sm">{d.description}</span>
              <span className="flex items-center gap-2 text-xs">
                <ProtocolBadge protocol={d.protocol} />
                <code>{d.address}</code>
                {existing.has(d.file) && <Badge variant="secondary" className="ml-auto">{t("已存在")}</Badge>}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {current && <DecoyDetail key={current} file={current} canAdd={!!services} onAdd={() => setAdding(true)} />}
      <DecoyPackDialog
        open={adding}
        services={services ?? []}
        initial={current ? [current] : []}
        onDone={onAdded}
        onClose={() => setAdding(false)}
      />
    </div>
  )
}

function DecoyDetail({ file, canAdd, onAdd }: { file: string; canAdd: boolean; onAdd: () => void }) {
  const t = useT()
  const { data, error } = useApi<{ source: string; config: ServiceConfig }>(`/api/config/decoys/${file}`)
  if (error) return <p className="text-sm text-destructive">{t(error)}</p>
  if (!data) return <Skeleton className="h-96" />
  const { config } = data
  const files = (config.ftp?.files as FtpFile[] | undefined) ?? []
  const commands = config.commands ?? []
  return (
    <Card>
      <CardHeader>
        <CardTitle>{config.description}</CardTitle>
        <CardDescription className="flex flex-wrap items-center gap-2">
          <ProtocolBadge protocol={config.protocol} />
          <code>{config.address}</code>
          <code className="text-xs break-all">{data.source}</code>
        </CardDescription>
        <CardAction>
          <Button size="sm" disabled={!canAdd} onClick={onAdd}>
            <PlusIcon /> {t("添加为服务")}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-5">
        {config.banner && (
          <Section title={t("连接横幅")}>
            <Bait text={config.banner} />
          </Section>
        )}
        {files.length > 0 && (
          <Section title={t("文件树")}>
            <ul className="divide-y rounded-lg border">
              {files.map((f, i) => (
                <li key={i} className="grid gap-2 px-3 py-2">
                  <FtpEntryTitle file={f} />
                  {f.content && <Bait text={String(f.content)} />}
                </li>
              ))}
            </ul>
          </Section>
        )}
        {(commands.length > 0 || config.fallbackCommand) && (
          <Section title={config.protocol === "http" ? t("诱饵路径与响应") : t("命令与响应")}>
            <ul className="divide-y rounded-lg border">
              {commands.map((c, i) => <Rule key={i} command={c} />)}
              {config.fallbackCommand && <Rule command={config.fallbackCommand} fallback />}
            </ul>
          </Section>
        )}
      </CardContent>
    </Card>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="grid gap-2" aria-label={title}>
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      {children}
    </section>
  )
}

function Rule({ command: c, fallback }: { command: Command; fallback?: boolean }) {
  const t = useT()
  return (
    <li className="grid gap-2 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        {fallback ? (
          <span className="text-xs font-medium">{t("兜底响应")}</span>
        ) : (
          <code className="min-w-0 text-xs break-all">
            <Printable text={c.regex} />
          </code>
        )}
        {c.methods?.map((m) => <Badge key={m} variant="outline">{m}</Badge>)}
        {c.statusCode != null && <Badge variant="outline">{c.statusCode}</Badge>}
        {c.severity && <Badge variant="secondary">{c.severity}</Badge>}
        {c.plugin && <Badge variant="secondary">{c.plugin}</Badge>}
      </div>
      {c.headers && c.headers.length > 0 && <Bait text={c.headers.join("\n")} dim />}
      {c.handler && <Bait text={String(c.handler)} />}
    </li>
  )
}

/** Bait is shown as text only, never rendered. */
export function Bait({ text, dim }: { text: string; dim?: boolean }) {
  return (
    <pre className={`max-h-60 overflow-auto rounded-md bg-muted p-2 font-mono text-xs break-all whitespace-pre-wrap ${dim ? "text-muted-foreground" : ""}`}>
      <Printable text={text} multiline />
    </pre>
  )
}
