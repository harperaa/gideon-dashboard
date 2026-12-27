"use client"

// Texts whose masks have to come from the server: what someone typed, and values in a URL,
// where a mask is written "m:<id>" (lib/mask-ref).
import { useEffect, useState } from "react"
import { api } from "@/lib/fetcher"
import { isLinkForm, linkForm } from "@/lib/mask-ref"

/** By the text asked about, and by its form in a URL. */
const known = new Map<string, string>()

/** The text as the dashboard shows it: with everything masked that always is. */
export async function maskedText(text: string): Promise<string> {
  const { text: out } = await api<{ text: string }>("/api/mask", { method: "POST", body: JSON.stringify({ text }) })
  if (known.size > 500) known.clear()
  known.set(linkForm(out), out)
  if (isLinkForm(text)) known.set(text, out)
  return out
}

/** What to show for a value from the URL; null until the server has said. */
export function useShown(text: string): string | null {
  const pending = isLinkForm(text)
  const [answer, setAnswer] = useState<{ text: string; out: string } | null>(null)
  useEffect(() => {
    if (!pending || known.has(text)) return
    let live = true
    maskedText(text).then(
      (out) => live && setAnswer({ text, out }),
      () => {}, // it stays hidden
    )
    return () => {
      live = false
    }
  }, [text, pending])
  if (!pending) return text
  return answer?.text === text ? answer.out : (known.get(text) ?? null)
}
