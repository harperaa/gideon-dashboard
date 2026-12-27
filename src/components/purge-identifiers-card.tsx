"use client"

import { useEffect, useState } from "react"
import { ChevronDownIcon, ChevronUpIcon, SaveIcon } from "lucide-react"
import { toast } from "sonner"
import { TextAreaField } from "@/components/form-fields"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useT } from "@/components/i18n"
import { api } from "@/lib/fetcher"

const CATEGORIES = [
  { key: "ips", label: "IP 地址", hint: "精确 IP 或 CIDR，例如 203.0.113.0/24（最大 IPv4 /8、IPv6 /16）", placeholder: "203.0.113.0/24\n198.51.100.7\n2001:db8::/32" },
  { key: "usernames", label: "用户名", hint: "精确匹配", placeholder: "example-user" },
  { key: "userAgents", label: "User-Agent", hint: "字面子串，区分大小写，至少 3 个字符", placeholder: "ExampleAgent/1.0" },
  { key: "strings", label: "文本子串", hint: "在命令、路径/URI、请求体、请求头等字段中查找的字面子串，至少 3 个字符", placeholder: "example-marker" },
] as const

type Category = (typeof CATEGORIES)[number]["key"]
type Lists = Record<Category, string[]>
interface View {
  configured: boolean
  reason: string | null
  lists: Lists
}
type Summary = Omit<View, "lists"> & { counts?: Record<Category, number> }

const toText = (l: Lists) => Object.fromEntries(CATEGORIES.map((c) => [c.key, l[c.key].join("\n")])) as Record<Category, string>
const toLists = (t: Record<Category, string>) =>
  Object.fromEntries(
    CATEGORIES.map((c) => [
      c.key,
      t[c.key]
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean),
    ]),
  ) as Lists

/**
 * Core config page: edit the "purge own test data" identifiers (GIDEON_PURGE_FILE).
 * Closed on every page load, and then it only knows how many there are: the lists are
 * fetched when it is opened.
 */
export function PurgeIdentifiersCard() {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [summary, setSummary] = useState<Summary | null>(null)
  const [view, setView] = useState<View | null>(null)
  const [text, setText] = useState<Record<Category, string> | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open) return
    api<Summary>("/api/purge/identifiers?counts=1")
      .then(setSummary)
      .catch((e) => setSummary({ configured: false, reason: (e as Error).message }))
  }, [open])

  const toggle = async () => {
    setOpen(!open)
    // Edits that were not saved are still there.
    if (open || dirty) return
    setView(null)
    setText(null)
    try {
      const v = await api<View>("/api/purge/identifiers")
      setView(v)
      setText(toText(v.lists))
    } catch (e) {
      setView({ configured: false, reason: (e as Error).message, lists: { ips: [], usernames: [], userAgents: [], strings: [] } })
    }
  }

  const save = async () => {
    if (!text) return
    setSaving(true)
    try {
      const v = await api<View>("/api/purge/identifiers", { method: "PUT", body: JSON.stringify(toLists(text)) })
      setView(v)
      setText(toText(v.lists))
      setSummary({ configured: v.configured, reason: v.reason, counts: Object.fromEntries(CATEGORIES.map((c) => [c.key, v.lists[c.key].length])) as Record<Category, number> })
      setDirty(false)
      toast.success(t("标识符已保存"), { description: t("无需重启；下次预览时生效") })
    } catch (e) {
      toast.error(t("保存失败"), { description: t((e as Error).message) })
    } finally {
      setSaving(false)
    }
  }

  const disabled = !view?.configured
  const current = open ? view : summary
  const counts = !open && summary?.configured && summary.counts

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("清除自己的测试数据")}</CardTitle>
        <CardDescription>
          {t("侧边栏「清除自己的测试数据」使用的标识符，保存到 GIDEON_PURGE_FILE。每行一个；与核心配置分开保存，无需重启。")}
        </CardDescription>
        <CardAction className="flex gap-2">
          <Button size="sm" variant="outline" aria-expanded={open} onClick={toggle}>
            {open ? <ChevronUpIcon /> : <ChevronDownIcon />} {t(open ? "收起标识符" : "展开标识符")}
          </Button>
          {(open || dirty) && (
            <Button size="sm" onClick={save} disabled={disabled || !dirty || saving}>
              <SaveIcon /> {t("保存")}
            </Button>
          )}
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-3">
        {current?.reason && <p className={current.configured ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{t(current.reason)}</p>}
        {counts && <p className="text-sm text-muted-foreground">{CATEGORIES.map((c) => `${t(c.label)}: ${counts[c.key]}`).join(" · ")}</p>}
        {open && <div className="grid gap-3 md:grid-cols-2">
          {CATEGORIES.map((c) => (
            <TextAreaField
              // The fields start over with what was loaded or saved.
              key={`${c.key} ${view?.lists[c.key].join("\n")}`}
              label={t(c.label)}
              yamlKey={c.key}
              hint={t(c.hint)}
              placeholder={c.placeholder}
              rows={4}
              disabled={disabled}
              value={text?.[c.key] ?? ""}
              onChange={(v) => {
                setText((cur) => cur && { ...cur, [c.key]: v ?? "" })
                setDirty(true)
              }}
            />
          ))}
        </div>}
      </CardContent>
    </Card>
  )
}
