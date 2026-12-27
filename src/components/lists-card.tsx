"use client"

import { useEffect, useState } from "react"
import { ChevronDownIcon, ChevronUpIcon, SaveIcon } from "lucide-react"
import { toast } from "sonner"
import { TextAreaField } from "@/components/form-fields"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useT } from "@/components/i18n"
import { api } from "@/lib/fetcher"

export interface ListCategory {
  key: string
  label: string
  hint: string
  placeholder: string
}

type Lists = Record<string, string[]>
export interface ListsView {
  configured: boolean
  reason: string | null
  lists: Lists
}
type Summary = Omit<ListsView, "lists"> & { counts?: Record<string, number> }

/**
 * Core config page: edit lists that have their own file and route (GET, GET ?counts=1, PUT).
 * Closed on every page load, and then it only knows how many entries there are: the lists
 * are fetched when it is opened.
 */
export function ListsCard({ url, title, description, categories, savedNote, note }: {
  url: string
  title: string
  description: string
  categories: readonly ListCategory[]
  /** Shown when the lists were saved. */
  savedNote: string
  /** More to say about what the route answered. */
  note?: (answer: Summary | ListsView) => React.ReactNode
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [summary, setSummary] = useState<Summary | null>(null)
  const [view, setView] = useState<ListsView | null>(null)
  const [text, setText] = useState<Record<string, string> | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)

  const perCategory = <T,>(value: (key: string) => T) => Object.fromEntries(categories.map((c) => [c.key, value(c.key)])) as Record<string, T>
  const toText = (l: Lists) => perCategory((k) => l[k].join("\n"))

  useEffect(() => {
    if (open) return
    api<Summary>(`${url}?counts=1`)
      .then(setSummary)
      .catch((e) => setSummary({ configured: false, reason: (e as Error).message }))
  }, [open, url])

  const toggle = async () => {
    setOpen(!open)
    // Edits that were not saved are still there.
    if (open || dirty) return
    setView(null)
    setText(null)
    try {
      const v = await api<ListsView>(url)
      setView(v)
      setText(toText(v.lists))
    } catch (e) {
      setView({ configured: false, reason: (e as Error).message, lists: perCategory(() => []) })
    }
  }

  const save = async () => {
    if (!text) return
    setSaving(true)
    try {
      const lists = perCategory((k) => text[k].split("\n").map((s) => s.trim()).filter(Boolean))
      const { lists: saved, ...rest } = await api<ListsView>(url, { method: "PUT", body: JSON.stringify(lists) })
      setView({ ...rest, lists: saved })
      setText(toText(saved))
      setSummary({ ...rest, counts: perCategory((k) => saved[k].length) })
      setDirty(false)
      toast.success(t("标识符已保存"), { description: t(savedNote) })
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
        <CardTitle>{t(title)}</CardTitle>
        <CardDescription>{t(description)}</CardDescription>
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
        {counts && <p className="text-sm text-muted-foreground">{categories.map((c) => `${t(c.label)}: ${counts[c.key]}`).join(" · ")}</p>}
        {current?.configured && note?.(current)}
        {open && <div className="grid gap-3 md:grid-cols-2">
          {categories.map((c) => (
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
