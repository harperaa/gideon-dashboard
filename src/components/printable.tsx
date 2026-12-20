import { Fragment } from "react"
import { printableParts } from "@/lib/printable"

/**
 * Log text with control characters, invalid bytes (U+FFFD) and other invisible characters
 * shown as dim escapes (\x00, \r, ·). Rendered as React text only.
 */
export function Printable({
  text,
  multiline = false,
  escapedClassName = "text-muted-foreground",
}: {
  text: string | null | undefined
  multiline?: boolean
  /** Colour of the escapes (dim against the surrounding text). */
  escapedClassName?: string
}) {
  const parts = printableParts(String(text ?? ""), multiline)
  return (
    <>
      {parts.map((p, i) =>
        p.escaped ? (
          <span key={i} data-escaped="" className={escapedClassName}>
            {p.text}
          </span>
        ) : (
          <Fragment key={i}>{p.text}</Fragment>
        ),
      )}
    </>
  )
}
