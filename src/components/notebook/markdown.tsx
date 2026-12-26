"use client"

import { Fragment, useMemo } from "react"
import Link from "next/link"
import { marked, type Token, type Tokens } from "marked"
import { Printable } from "@/components/printable"
import { CodeBlock } from "@/components/drill/parts"

// Notes are untrusted. `marked` only splits them into tokens here; its HTML output is never
// used. Each token becomes a React element from the short list below and everything else,
// raw HTML and images included, is shown as the text it was written as.

/** Nested deeper than this, the source is shown. */
const MAX_DEPTH = 12

/** A link to a page of this dashboard, or null for any other address. */
export function internalHref(href: string): string | null {
  if (!href.startsWith("/")) return null
  try {
    const base = "http://dashboard.invalid"
    const url = new URL(href, base) // as a browser reads it: "//x", "/\x" and "/\t/x" leave the origin
    if (url.origin !== base || /^\/(?:api|_next)(?:\/|$)/i.test(url.pathname)) return null
    return url.pathname + url.search + url.hash
  } catch {
    return null
  }
}

const Text = ({ children }: { children: string }) => <Printable text={children} multiline />

function render(tokens: Token[] | undefined, depth: number): React.ReactNode {
  return tokens?.map((token, i) => <Fragment key={i}>{one(token as Tokens.Generic, depth + 1)}</Fragment>)
}

function one(token: Tokens.Generic, depth: number): React.ReactNode {
  if (depth > MAX_DEPTH) return <Text>{token.raw}</Text>
  const inner = () => render(token.tokens, depth)
  switch (token.type) {
    case "space":
      return null
    case "heading":
      return <p className="font-semibold">{inner()}</p>
    case "paragraph":
      return <p>{inner()}</p>
    case "text":
      return token.tokens ? inner() : <Text>{token.text}</Text>
    case "escape":
      return <Text>{token.text}</Text>
    case "strong":
      return <strong>{inner()}</strong>
    case "em":
      return <em>{inner()}</em>
    case "del":
      return <del>{inner()}</del>
    case "br":
      return <br />
    case "hr":
      return <hr />
    case "codespan":
      return <code className="rounded bg-muted px-1 font-mono text-[0.85em] break-all"><Text>{token.text}</Text></code>
    case "code":
      return <CodeBlock><Text>{token.text}</Text></CodeBlock>
    case "blockquote":
      return <blockquote className="space-y-2 border-l-2 pl-3 text-muted-foreground">{inner()}</blockquote>
    case "list": {
      const items = (token as Tokens.List).items.map((item, i) => <li key={i}>{render(item.tokens, depth)}</li>)
      return token.ordered ? <ol start={token.start || 1} className="list-decimal pl-5">{items}</ol> : <ul className="list-disc pl-5">{items}</ul>
    }
    case "checkbox":
      return token.checked ? "☑ " : "☐ "
    case "link": {
      const href = internalHref(token.href)
      if (href) return <Link href={href} className="text-chart-1 underline">{inner()}</Link>
      // Any other address is only text, and always shown, whatever the link calls itself.
      return token.text === token.href ? <Text>{token.text}</Text> : <>{inner()} (<Text>{token.href}</Text>)</>
    }
    default: // html, image, table, def and anything a newer version adds
      return <span className="whitespace-pre-wrap"><Text>{token.raw}</Text></span>
  }
}

/** A note or comment. Links work only when they lead to a page of this dashboard. */
export function Markdown({ source }: { source: string }) {
  const content = useMemo(() => {
    try {
      return render(marked.lexer(source, { gfm: true, breaks: true }), 0)
    } catch {
      return <p className="whitespace-pre-wrap"><Text>{source}</Text></p> // nested too deep for the parser
    }
  }, [source])
  return <div data-slot="markdown" className="space-y-2 text-sm break-words">{content}</div>
}
