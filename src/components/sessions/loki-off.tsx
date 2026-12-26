"use client"

import { useT } from "@/components/i18n"

/** Shown instead of what needs the thread index. */
export function LokiOff() {
  const t = useT()
  return (
    <div className="rounded-xl border border-dashed p-8 text-center">
      <p className="text-sm font-medium">{t("仅在使用日志文件数据源时可用")}</p>
      <p className="mx-auto mt-1 max-w-prose text-sm text-muted-foreground">
        {t("此页面需要完整的日志来把事件归入会话。当前数据源是 Loki；请改用 GIDEON_LOG_FILE。事件日志页面仍可使用。")}
      </p>
    </div>
  )
}
