"use client"

import Link from "next/link"
import { ArrowRightIcon } from "lucide-react"
import { DIAGRAMS } from "@/components/docs/diagrams"
import { Glossary } from "@/components/docs/glossary"
import { AskAnalyst } from "@/components/drill/ask-analyst"
import { useT } from "@/components/i18n"
import { PageHeader } from "@/components/page-header"
import { GLOSSARY, termAnchor } from "@/lib/docs/glossary"
import { CONCEPTS, HOWTOS, PAGE_TEXT as P } from "@/lib/docs/guide"

const TERMS = new Map(GLOSSARY.map((e) => [e.id, e.term[0]]))
const CARD = "scroll-mt-20 space-y-3 rounded-xl border bg-card p-4"
const JUMP = "text-muted-foreground hover:text-foreground hover:underline"

/** How to use the dashboard. The content is data in src/lib/docs. */
export default function DocsPage() {
  const t = useT()
  return (
    <>
      <PageHeader title={t(P.title[0])} description={t(P.description[0])} />
      <div className="grid items-start gap-4 p-4 md:p-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-8">
          <nav aria-label={t(P.contents[0])} className="grid gap-4 rounded-xl border bg-card p-4 text-sm sm:grid-cols-3">
            <div className="space-y-1">
              <a href="#concepts" className="font-medium hover:underline">{t(P.concepts[0])}</a>
              <ul className="space-y-0.5">{CONCEPTS.map((c) => <li key={c.id}><a href={`#concept-${c.id}`} className={JUMP}>{t(c.title[0])}</a></li>)}</ul>
            </div>
            <div className="space-y-1">
              <a href="#howtos" className="font-medium hover:underline">{t(P.howtos[0])}</a>
              <ul className="space-y-0.5">{HOWTOS.map((h) => <li key={h.id}><a href={`#howto-${h.id}`} className={JUMP}>{t(h.title[0])}</a></li>)}</ul>
            </div>
            <div className="space-y-1">
              <a href="#glossary" className="font-medium hover:underline">{t(P.glossary[0])}</a>
              <p className="text-muted-foreground">{t(P.count[0], { n: GLOSSARY.length })}</p>
            </div>
          </nav>

          <section aria-labelledby="concepts" className="space-y-3">
            <h2 id="concepts" className="scroll-mt-20 text-base font-semibold">{t(P.concepts[0])}</h2>
            {CONCEPTS.map((c) => (
              <article key={c.id} id={`concept-${c.id}`} className={CARD}>
                <h3 className="text-sm font-semibold">{t(c.title[0])}</h3>
                {c.diagrams.map((id) => {
                  const Diagram = DIAGRAMS[id]
                  return <Diagram key={id} />
                })}
                <div className="max-w-3xl space-y-2 text-sm">{c.body.map((b) => <p key={b[0]}>{t(b[0])}</p>)}</div>
                <p className="text-xs text-muted-foreground">
                  {t(P.readNext[0])}
                  {c.terms.map((id, i) => (
                    <span key={id}>
                      {i === 0 ? " · " : ", "}
                      <a href={`#${termAnchor(id)}`} className="underline decoration-border underline-offset-2 hover:text-foreground">{t(TERMS.get(id) ?? id)}</a>
                    </span>
                  ))}
                </p>
              </article>
            ))}
          </section>

          <section aria-labelledby="howtos" className="space-y-3">
            <h2 id="howtos" className="scroll-mt-20 text-base font-semibold">{t(P.howtos[0])}</h2>
            <div className="grid items-start gap-3 lg:grid-cols-2">
              {HOWTOS.map((h) => (
                <article key={h.id} id={`howto-${h.id}`} className={CARD}>
                  <h3 className="text-sm font-semibold">{t(h.title[0])}</h3>
                  <p className="text-sm text-muted-foreground">{t(h.intro[0])}</p>
                  <ol className="list-decimal space-y-2 pl-5 text-sm marker:text-muted-foreground">
                    {h.steps.map((s) => (
                      <li key={s.text[0]}>
                        {t(s.text[0])}
                        {s.link && (
                          <Link href={s.link.href} className="mt-0.5 flex w-fit items-center gap-1 text-xs font-medium text-chart-1 hover:underline">
                            {t(s.link.label[0])} <ArrowRightIcon className="size-3" />
                          </Link>
                        )}
                      </li>
                    ))}
                  </ol>
                </article>
              ))}
            </div>
          </section>

          <section aria-labelledby="glossary" className="space-y-3">
            <h2 id="glossary" className="scroll-mt-20 text-base font-semibold">{t(P.glossary[0])}</h2>
            <Glossary />
          </section>
        </div>

        {/* Beside the page and in view while reading, or above it where there is no room. */}
        <div className="rounded-xl border bg-card empty:hidden max-xl:order-first xl:sticky xl:top-20 xl:max-h-[calc(100vh-6rem)] xl:overflow-y-auto">
          <AskAnalyst docs offNote={t(P.chatOff[0])} />
        </div>
      </div>
    </>
  )
}
