"use client"

import { useState } from "react"
import { CopyIcon } from "lucide-react"
import { toast } from "sonner"
import { SwitchField, TextField } from "@/components/form-fields"
import { useT } from "@/components/i18n"
import { Printable } from "@/components/printable"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { buildCommand } from "@/lib/infra/spec"
import { hasHidden } from "@/lib/printable"

/** The command that builds a saved spec, to copy. The dashboard never runs it. */
export function BuildCommand({ file, unsaved }: { file: string | null; unsaved: boolean }) {
  const t = useT()
  const [custom, setCustom] = useState<string>()
  const [dryRun, setDryRun] = useState(false)
  const [force, setForce] = useState(false)
  const suggested = file ? `environments/${file.replace(/\.yaml$/, "")}` : ""
  const out = custom || suggested
  const error = hasHidden(out) ? t("不能包含控制字符") : null
  const command = file && !error ? buildCommand(file, out, { force, dryRun }) : null

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command!)
      toast.success(t("已复制"))
    } catch {
      toast.error(t("无法访问剪贴板，请手动选择并复制"))
    }
  }

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{t("构建命令")}</CardTitle>
        <CardDescription>{t("在服务器上的 gideon 目录中运行。仪表盘只保存配置，从不运行 gideon。")}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {command ? (
          <div className="flex items-start gap-2 rounded-md bg-muted p-3">
            <code data-testid="build-command" className="min-w-0 flex-1 font-mono text-xs break-all whitespace-pre-wrap"><Printable text={command} /></code>
            <Button variant="ghost" size="icon-sm" aria-label={t("复制命令")} onClick={copy}><CopyIcon /></Button>
          </div>
        ) : (
          !error && <p className="text-xs text-muted-foreground">{t("保存配置后，这里会显示命令。")}</p>
        )}
        {command && unsaved && <p className="text-xs text-amber-700 dark:text-amber-400">{t("有未保存的更改：命令使用的是已保存的文件。")}</p>}
        {file && (
          <>
            <TextField label={t("输出目录")} yamlKey="--out" mono value={custom ?? suggested} onChange={(v) => setCustom(v ?? "")} placeholder={suggested} error={error} hint={t("gideon 要求此参数。请使用单独的目录，不要使用正在运行的 gideon 的 configurations 目录。")} />
            <SwitchField label={t("试运行")} yamlKey="--dry-run" checked={dryRun} onChange={setDryRun} hint={t("只检查并显示结果，不写入任何文件")} />
            <SwitchField
              label={t("覆盖已有文件")}
              yamlKey="--force"
              checked={force}
              onChange={setForce}
              hint={t("如果输出目录中已有同名文件，不加此选项时构建会停止。加上后会替换这些文件（包括其中的 gideon.yaml 和手动修改），其他文件保留。")}
            />
          </>
        )}
      </CardContent>
    </Card>
  )
}
