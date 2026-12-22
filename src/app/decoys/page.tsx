"use client"

import { AlertTriangleIcon, SparklesIcon } from "lucide-react"
import { ContentPanel } from "@/components/decoys/content-panel"
import { FtpFilesEditor, ftpInvalid, ftpUpdate } from "@/components/decoys/ftp-files-editor"
import { HttpResponsesEditor, responseInvalid, responseUpdate } from "@/components/decoys/http-responses-editor"
import { PackBrowser } from "@/components/decoys/pack-browser"
import { useT } from "@/components/i18n"
import { PageHeader } from "@/components/page-header"
import { RestartButton } from "@/components/restart-button"
import { Badge } from "@/components/ui/badge"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useApi } from "@/lib/fetcher"
import type { ServiceFile } from "@/lib/types"

export default function DecoysPage() {
  const t = useT()
  const { data, error, reload } = useApi<{ services: ServiceFile[] }>("/api/config/services")

  return (
    <>
      <PageHeader title={t("诱饵内容")} description={t("攻击者在蜜罐中看到的文件和响应")}>
        <RestartButton />
      </PageHeader>
      <div className="grid gap-4 p-4 md:p-6">
        <p className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs">
          <AlertTriangleIcon className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
          {t("这里的一切都会交给攻击者。诱饵中的密钥必须是合成的 EXAMPLE 值或你自己的诱饵令牌，切勿使用真实凭据。")}
        </p>
        {error && <p className="text-sm text-destructive">{t(error)}</p>}
        {/* Panels stay mounted, so unsaved edits survive switching tabs. */}
        <Tabs defaultValue="pack">
          <TabsList>
            <TabsTrigger value="pack">{t("诱饵包")}</TabsTrigger>
            <TabsTrigger value="ftp">{t("FTP 文件")}</TabsTrigger>
            <TabsTrigger value="http">{t("HTTP 响应")}</TabsTrigger>
          </TabsList>
          <TabsContent value="pack" keepMounted className="pt-2">
            <PackBrowser services={data?.services} onAdded={reload} />
          </TabsContent>
          <TabsContent value="ftp" keepMounted className="pt-2">
            <ContentPanel services={data?.services} protocol="ftp" Editor={FtpFilesEditor} update={ftpUpdate} invalid={ftpInvalid} onSaved={reload} />
          </TabsContent>
          <TabsContent value="http" keepMounted className="pt-2">
            <ContentPanel services={data?.services} protocol="http" Editor={HttpResponsesEditor} update={responseUpdate} invalid={responseInvalid} onSaved={reload} />
          </TabsContent>
        </Tabs>
        {/* Placeholder: waits for a gideon endpoint that generates bait. */}
        <section aria-label={t("生成诱饵文件")} className="grid gap-1 rounded-lg border border-dashed p-4 text-muted-foreground">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <SparklesIcon className="size-4" /> {t("生成诱饵文件")} <Badge variant="outline">{t("尚不可用")}</Badge>
          </h2>
          <p className="text-xs">{t("计划中的功能：由 gideon 生成合成的诱饵文件。需要 gideon 先提供相应接口。")}</p>
        </section>
      </div>
    </>
  )
}
