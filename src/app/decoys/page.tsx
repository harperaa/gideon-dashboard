"use client"

import { AlertTriangleIcon } from "lucide-react"
import { BaitCatalogue } from "@/components/decoys/bait-catalogue"
import { BaitContext } from "@/components/decoys/bait-select"
import { Canaries } from "@/components/decoys/canaries"
import { ContentPanel } from "@/components/decoys/content-panel"
import { FtpFilesEditor, ftpInvalid, ftpUpdate } from "@/components/decoys/ftp-files-editor"
import { HttpResponsesEditor, responseInvalid, responseUpdate } from "@/components/decoys/http-responses-editor"
import { PackBrowser } from "@/components/decoys/pack-browser"
import { useT } from "@/components/i18n"
import { PageHeader } from "@/components/page-header"
import { RestartButton } from "@/components/restart-button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import type { BaitState } from "@/lib/bait/types"
import { useApi } from "@/lib/fetcher"
import type { ServiceFile } from "@/lib/types"

export default function DecoysPage() {
  const t = useT()
  const { data, error, reload } = useApi<{ services: ServiceFile[] }>("/api/config/services")

  const { data: bait, error: baitError } = useApi<BaitState>("/api/config/bait")
  const { data: canaries } = useApi<{ enabled: boolean; ready: boolean }>("/api/canaries/status")

  return (
    <BaitContext value={bait}>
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
        <Tabs defaultValue="pack" className="min-w-0">
          <TabsList className="max-w-full justify-start overflow-x-auto">
            <TabsTrigger value="pack">{t("诱饵包")}</TabsTrigger>
            <TabsTrigger value="bait">{t("诱饵模板库")}</TabsTrigger>
            <TabsTrigger value="ftp">{t("FTP 文件")}</TabsTrigger>
            <TabsTrigger value="http">{t("HTTP 响应")}</TabsTrigger>
            {canaries?.enabled && <TabsTrigger value="canaries">{t("诱饵令牌")}</TabsTrigger>}
          </TabsList>
          <TabsContent value="pack" keepMounted className="pt-2">
            <PackBrowser services={data?.services} onAdded={reload} />
          </TabsContent>
          <TabsContent value="bait" className="pt-2">
            {baitError ? <p className="text-sm text-destructive">{t(baitError)}</p> : <BaitCatalogue bait={bait} />}
          </TabsContent>
          <TabsContent value="ftp"keepMounted className="pt-2">
            <ContentPanel services={data?.services} protocol="ftp" Editor={FtpFilesEditor} update={ftpUpdate} invalid={ftpInvalid} onSaved={reload} />
          </TabsContent>
          <TabsContent value="http" keepMounted className="pt-2">
            <ContentPanel services={data?.services} protocol="http" Editor={HttpResponsesEditor} update={responseUpdate} invalid={responseInvalid} onSaved={reload} />
          </TabsContent>
          {canaries?.enabled && (
            <TabsContent value="canaries" className="pt-2">
              <Canaries ready={canaries.ready} />
            </TabsContent>
          )}
        </Tabs>
      </div>
    </BaitContext>
  )
}
