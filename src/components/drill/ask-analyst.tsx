"use client"

import { useEffect, useRef, useState } from "react"
import { SendIcon } from "lucide-react"
import { AttackText } from "@/components/attack"
import { useT } from "@/components/i18n"
import { Printable } from "@/components/printable"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { ASK_ERRORS, byteLength, MAX_DOCS_QUESTION_BYTES, MAX_QUESTION_BYTES, type AskAnswer, type AskFailure, type AskRequest } from "@/lib/analyst"
import { request, TimeoutError, useApi } from "@/lib/fetcher"
import { maskedText } from "@/lib/shown"
import { Section } from "./parts"

interface Turn {
  /** As the server shows it, with everything masked that always is. Null when it could not say. */
  question: string | null
  answer?: AskAnswer
  error?: string
}

/**
 * Asks gideon's analyst about the open session or captured file, or a general question
 * without one, through the dashboard's own API. With `docs` it asks about the docs page:
 * the server adds the excerpts. When the analyst isn't set up it is hidden, or replaced by
 * `offNote`. Answers come from a model that read attacker input: plain escaped text, no
 * markdown, no links. ATT&CK technique IDs in them get their tooltip.
 */
export function AskAnalyst({ sessionId, sha256, offNote, docs = false }: { sessionId?: string; sha256?: string; offNote?: string; docs?: boolean }) {
  const t = useT()
  const { data } = useApi<{ enabled: boolean; ready: boolean }>("/api/analyst/ask")
  if (!data) return null
  if (!data.enabled) {
    return offNote ? (
      <Section title={t(docs ? "询问此页面" : "询问分析员")}>
        <p className="text-sm text-muted-foreground">{offNote}</p>
      </Section>
    ) : null
  }
  return <Chat key={`${sessionId ?? ""}|${sha256 ?? ""}`} about={{ ...(sessionId ? { sessionId } : {}), ...(sha256 ? { sha256 } : {}) }} ready={data.ready} docs={docs} />
}

function Chat({ about, ready, docs }: { about: Omit<AskRequest, "question">; ready: boolean; docs: boolean }) {
  const t = useT()
  const [question, setQuestion] = useState("")
  const [turns, setTurns] = useState<Turn[]>([])
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])

  const general = !about.sessionId && !about.sha256
  const text = question.trim()
  const tooLong = byteLength(text) > (docs ? MAX_DOCS_QUESTION_BYTES : MAX_QUESTION_BYTES)
  const canSend = ready && !busy && !!text && !tooLong

  async function send() {
    if (!canSend) return
    const ac = new AbortController()
    pending.current = ac
    setBusy(true)
    let turn: Omit<Turn, "question">
    try {
      const { res, body } = await request(docs ? "/api/docs/ask" : "/api/analyst/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: ac.signal,
        body: JSON.stringify({ question: text, ...about }),
        timeoutMs: 90_000, // the server waits up to 30 s for the model
      })
      turn = res.ok ? { answer: body as AskAnswer } : { error: failureText(body as Partial<AskFailure> | null) }
    } catch (e) {
      turn = { error: e instanceof TimeoutError ? e.message : t(ASK_ERRORS.unreachable) }
    }
    const shown = ac.signal.aborted ? null : await maskedText(text).catch(() => null)
    if (ac.signal.aborted) return // the drawer was closed
    setTurns((prev) => [...prev, { question: shown, ...turn }])
    if (turn.answer) setQuestion("")
    setBusy(false)
  }

  function failureText(f: Partial<AskFailure> | null) {
    const message = f?.code && Object.hasOwn(ASK_ERRORS, f.code) ? t(ASK_ERRORS[f.code]) : (f?.error ?? t(ASK_ERRORS.unreachable))
    return f?.retryAfter ? message + " " + t("（{n} 秒后可重试）", { n: f.retryAfter }) : message
  }

  return (
    <Section title={t(docs ? "询问此页面" : "询问分析员")}>
      {general && (
        <p className="text-xs text-muted-foreground">
          {docs
            ? t("分析员根据本页中与问题相关的段落和一般安全知识回答，看不到你的事件。与其他分析员问题共用次数限制")
            : t("一般性问题：模型只看到你的问题，看不到你的事件。要询问某个会话或文件，请从列表中打开它")}
        </p>
      )}
      {turns.length > 0 && (
        <ol className="space-y-3" aria-live="polite">
          {turns.map((x, i) => (
            <li key={i} className="space-y-1.5">
              {x.question && <p className="ml-8 rounded-lg bg-muted px-3 py-2 text-sm break-words whitespace-pre-wrap">{x.question}</p>}
              {x.answer ? (
                <div data-slot="answer" className="mr-8 space-y-1 rounded-lg border px-3 py-2">
                  <p className="text-sm break-words whitespace-pre-wrap">
                    <AttackText text={x.answer.answer} multiline />
                  </p>
                  {x.answer.clipped && <p className="text-xs text-muted-foreground">{t("回答过长，仅显示开头部分")}</p>}
                  <p className="font-mono text-[11px] text-muted-foreground">
                    <Printable text={[x.answer.provider, x.answer.model].filter(Boolean).join(" / ")} />
                  </p>
                </div>
              ) : (
                <p role="alert" className="text-sm text-destructive">{x.error}</p>
              )}
            </li>
          ))}
        </ol>
      )}
      <div className="space-y-2">
        <Textarea
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void send()
            }
          }}
          disabled={!ready || busy}
          aria-label={t("问题")}
          aria-invalid={tooLong}
          placeholder={docs ? t("例如：为什么被截断的文件哈希不可信？") : general ? t("例如：技术 T1105 是什么？") : t("例如：攻击者想做什么？")}
        />
        <div className="flex items-center justify-between gap-3">
          <p className={`text-xs ${!ready || tooLong ? "text-destructive" : "text-muted-foreground"}`}>
            {!ready
              ? t("分析员配置有误，请检查服务端的 GIDEON_ANALYST_URL 和 GIDEON_ANALYST_TOKEN")
              : tooLong
                ? t(ASK_ERRORS.too_large)
                : t("每个问题单独回答，不会记住之前的对话。回答由语言模型生成，可能有误")}
          </p>
          <Button type="button" size="sm" disabled={!canSend} onClick={() => void send()}>
            <SendIcon /> {busy ? t("回答中…") : t("提问")}
          </Button>
        </div>
      </div>
    </Section>
  )
}
