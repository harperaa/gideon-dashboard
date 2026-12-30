"use client"

import { useId, useRef, useState } from "react"
import { PlusIcon } from "lucide-react"
import { toast } from "sonner"
import { useT } from "@/components/i18n"
import { Printable } from "@/components/printable"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverDescription, PopoverTitle } from "@/components/ui/popover"
import { Textarea } from "@/components/ui/textarea"
import { byteLength } from "@/lib/analyst"
import { clipText } from "@/lib/mask-ref"
import { ITEM_TYPES, itemLabel, keyOf, MAX_NOTE_BYTES, MAX_TITLE, type ItemInput } from "@/lib/notebook/types"
import { printable } from "@/lib/printable"
import { cn } from "cn"
import { membersOf, useNotebook } from "./provider"

/** Stands for "a new one" among the IDs of the investigations. */
const NEW = ""

/**
 * The "+" beside any indicator: puts it in an investigation of the IR notebook. Shows how
 * many it is in, with their names on hover. Nothing for a value that can't be an item.
 */
export function AddToInvestigation({ item, className }: { item: ItemInput; className?: string }) {
  const t = useT()
  const notebook = useNotebook()
  const trigger = useRef<HTMLButtonElement>(null)
  // The picker exists once it was opened: a table shows many of these.
  const [state, setState] = useState<"unused" | "open" | "closed">("unused")
  const key = keyOf(item.type, item.value)
  if (!notebook || !key) return null

  const members = membersOf(notebook.index, key)
  const shown = clipText(printable(itemLabel(item.type, item.value, item.snapshot)), 80)
  const names = members.map((m) => m.title).join("\n")
  const label = t("将 {name} 加入调查", { name: shown })
  return (
    // Rows and cards behind it open on a click. Events of the picker bubble through here too.
    <span data-slot="add-to-investigation" data-type={item.type} className={cn("inline-flex shrink-0 items-center gap-0.5 align-middle font-sans", className)} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <Button
        ref={trigger}
        type="button"
        variant="ghost"
        size="icon-xs"
        className="size-5 text-muted-foreground"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={state === "open"}
        title={label}
        onClick={() => setState("open")}
      >
        <PlusIcon />
      </Button>
      {members.length > 0 && (
        <span
          data-slot="investigation-count"
          className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-chart-1/15 px-1 text-[10px] font-semibold tabular-nums"
          title={names}
          aria-label={t("在 {n} 个调查中：{names}", { n: members.length, names: members.map((m) => m.title).join(", ") })}
          role="img"
        >
          {members.length}
        </span>
      )}
      {state !== "unused" && (
        <Popover open={state === "open"} onOpenChange={(open) => setState(open ? "open" : "closed")}>
          {/* Moves up over the "+" where there is no room below it, and scrolls if it is taller than the screen. */}
          <PopoverContent anchor={trigger} finalFocus={trigger} align="start" collisionAvoidance={{ side: "shift", fallbackAxisSide: "none" }} className="max-h-(--available-height) w-80 overflow-y-auto">
            <Picker item={item} members={new Set(members.map((m) => m.id))} onDone={() => setState("closed")} />
          </PopoverContent>
        </Popover>
      )}
    </span>
  )
}

function Picker({ item, members, onDone }: { item: ItemInput; members: Set<string>; onDone: () => void }) {
  const t = useT()
  const id = useId()
  const { index, change } = useNotebook()!
  const open = (index?.investigations ?? []).filter((i) => i.status === "open")
  const [picked, setPicked] = useState<string | null>(null)
  const [title, setTitle] = useState("")
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState(false)
  // The latest one it isn't in yet, until another is picked.
  const choice = picked ?? open.find((i) => !members.has(i.id))?.id ?? NEW
  const tooLong = byteLength(note.trim()) > MAX_NOTE_BYTES
  const ready = !!index && !busy && !tooLong && (choice !== NEW || !!title.trim())

  async function add(e: React.FormEvent) {
    e.preventDefault()
    if (!ready) return
    setBusy(true)
    const done = await change({ op: "addItem", ...(choice === NEW ? { title: title.trim() } : { investigation: choice }), item, ...(note.trim() ? { note: note.trim() } : {}) })
    setBusy(false)
    if (!done) return
    toast.success(t("已加入调查「{name}」", { name: choice === NEW ? title.trim() : (open.find((i) => i.id === choice)?.title ?? "") }))
    onDone()
  }

  const option = (value: string, label: React.ReactNode, disabled = false) => (
    <label key={value} className={cn("flex items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-muted", disabled && "opacity-60")}>
      <input type="radio" name={`${id}-to`} value={value} checked={choice === value} disabled={disabled} onChange={() => setPicked(value)} className="accent-primary" />
      {label}
    </label>
  )
  return (
    <form onSubmit={add} className="space-y-3">
      <div>
        <PopoverTitle>{t("加入调查")}</PopoverTitle>
        <PopoverDescription className="truncate">
          {t(ITEM_TYPES[item.type])}: <span className="font-mono"><Printable text={itemLabel(item.type, item.value, item.snapshot)} /></span>
        </PopoverDescription>
      </div>
      <div role="radiogroup" aria-label={t("加入调查")} className="space-y-2">
        {/* Not in the list below: there it could be scrolled out of sight. */}
        {option(NEW, t("新建调查"))}
        {choice === NEW && <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={MAX_TITLE} aria-label={t("调查标题")} placeholder={t("调查标题")} required />}
        {open.length > 0 && (
          <div role="group" aria-labelledby={`${id}-open`}>
            <p id={`${id}-open`} className="mb-1 text-xs text-muted-foreground">{t("进行中的调查")}</p>
            {/* On a low screen, what the rest of the popup (18rem) leaves, but two rows at least. */}
            <div data-slot="open-investigations" className="max-h-[clamp(3.5rem,calc(var(--available-height)-18rem),12rem)] overflow-y-auto">
              {open.map((i) =>
                option(
                  i.id,
                  <>
                    <span className="min-w-0 flex-1 truncate"><Printable text={i.title} /></span>
                    {members.has(i.id) && <span className="text-xs text-muted-foreground">{t("已加入")}</span>}
                  </>,
                  members.has(i.id),
                ),
              )}
            </div>
          </div>
        )}
      </div>
      <Textarea value={note} onChange={(e) => setNote(e.target.value)} aria-label={t("备注（可选）")} aria-invalid={tooLong} placeholder={t("备注（可选）")} className="min-h-14" />
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>{t("取消")}</Button>
        <Button type="submit" size="sm" disabled={!ready}>{t("加入")}</Button>
      </div>
    </form>
  )
}
