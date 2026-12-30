"use client"

import { useT } from "@/components/i18n"
import { PageHeader } from "@/components/page-header"
import { SharePanel } from "@/components/share/share-preview"
import { SharedOpencti } from "@/components/share/shared-opencti"
import { SharedPulses } from "@/components/share/shared-pulses"
import { Skeleton } from "@/components/ui/skeleton"
import { useApi } from "@/lib/fetcher"
import type { SharedList } from "@/lib/share"

export default function SharePage() {
  const t = useT()
  const { data, error, reload } = useApi<SharedList>("/api/share")
  return (
    <>
      <PageHeader title={t("共享")} description={t("与他人共享攻击者的 IP 地址和文件哈希")} />
      <div className="grid max-w-5xl gap-4 p-4 md:p-6">
        <SharePanel onShared={reload} />
        {error && <p className="text-sm text-destructive">{t(error)}</p>}
        {data ? <SharedPulses list={data} onChanged={reload} /> : !error && <Skeleton className="h-40" />}
        {data && <SharedOpencti list={data.opencti} onChanged={reload} />}
      </div>
    </>
  )
}
