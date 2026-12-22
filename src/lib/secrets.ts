import type { SecretStatus } from "@/lib/types"

// Shared by server and browser: how a secret of a YAML file is shown without its value.

/** Stands in for a literal secret in the YAML text sent to the browser. */
export const REDACTED = "<redacted>"

/** A URL with userinfo, or with a key or token in its query. */
export const SECRET_URL = /[a-z][\w+.-]*:\/\/\S*@|[a-z][\w+.-]*:\/\/\S*[?&][^=&\s]*(token|secret|passw|key|signature)[^=&\s]*=[^&\s]/i

/** Only a bare reference: "${VAR:-default}" carries a literal default. */
const ENV_REF = /^\$\{([A-Za-z_]\w*)\}$/

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)

export const isSecretStatus = (v: unknown): v is SecretStatus =>
  isObj(v) && typeof v.set === "boolean" && Object.keys(v).every((k) => k === "set" || k === "source" || k === "var")

/** Status of a secret's value in a file. */
export function secretStatus(value: unknown): SecretStatus {
  if (value === null || value === undefined) return { set: false }
  if (typeof value === "object" && Object.keys(value).length === 0) return { set: false }
  if (typeof value === "string") {
    const text = value.trim()
    if (!text) return { set: false }
    const ref = ENV_REF.exec(text)
    if (ref) return { set: true, source: "env", var: ref[1] }
  }
  return { set: true, source: "literal" }
}

/** Status of a field in the editor, whose value is a status object or YAML text. */
export const editorSecret = (value: unknown): SecretStatus => (isSecretStatus(value) ? value : secretStatus(value))

/** True when an ordinary field, such as a URL with credentials, was hidden. */
export const isHidden = (value: unknown) => isSecretStatus(value) || value === REDACTED

/** Turns status objects back into the text the redacted YAML has for them. */
export function statusesToText<T>(value: T): T {
  const walk = (v: unknown): unknown => {
    if (isSecretStatus(v)) return !v.set ? undefined : v.source === "env" ? `\${${v.var}}` : REDACTED
    if (Array.isArray(v)) return v.map(walk)
    return isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v
  }
  return walk(value) as T
}
