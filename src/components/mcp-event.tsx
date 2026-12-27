import { Fact } from "@/components/drill/parts"
import { useT } from "@/components/i18n"
import { Printable } from "@/components/printable"
import { gateLabel } from "@/lib/gate"
import type { McpClient } from "@/lib/mcp"
import { isRefusal, REPLY_SOURCES } from "@/lib/reply-source"

/** What an MCP client said about itself, and that these are only its own words. */
export function McpView({ client: m }: { client: McpClient }) {
  const t = useT()
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        {m.name && <Fact label={t("客户端名称")} value={<Printable text={m.name} />} />}
        {m.version && <Fact label={t("客户端版本")} value={<Printable text={m.version} />} />}
        {m.protocol && <Fact label={t("协议版本")} value={<Printable text={m.protocol} />} />}
        {m.toolsListed && <Fact label={t("列出了工具")} value={t("是")} />}
      </div>
      <p className="text-xs text-muted-foreground">{t("名称和版本是访客自己说的，可以随意填写。这不能证明对方是 AI。")}</p>
    </div>
  )
}

/** Where the decoy's reply came from. */
export function ReplySourceView({ source }: { source: string }) {
  const t = useT()
  return (
    <div className="space-y-1 text-sm">
      <p title={source}><Printable text={gateLabel(REPLY_SOURCES, source, t)} /></p>
      {isRefusal(source) && <p className="text-xs text-muted-foreground">{t("访客看到的是一条可信的错误信息。")}</p>}
    </div>
  )
}
