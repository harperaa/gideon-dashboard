import YAML from "yaml"
import type { ServiceConfig } from "@/lib/types"
import type { DecoyInfo } from "./plan"

// gideon's profile services and decoy pack, bundled so the dashboard can add them
// without the gideon binary. Each file in ./pack starts with comment lines naming its
// path and commit in github.com/harperaa/gideon; the rest is the upstream file, except
// where an "# Adapted:" line says otherwise. Secrets in them are synthetic bait.
// Not `import: "default"`: production builds rename that export of a text module and
// then no longer find it.
const FILES = import.meta.glob<{ default: string }>("./pack/*.yaml", { query: "?raw", eager: true })

const HEADER = /^(?:# (?:Source|Commit|Adapted): .*\n)+/

export interface Decoy {
  file: string
  /** Path in the gideon repository. */
  source: string
  /** The service YAML as it is written, without the vendoring header. */
  raw: string
  config: ServiceConfig
}

export const DECOYS: ReadonlyMap<string, Decoy> = new Map(
  Object.entries(FILES).map(([key, { default: text }]) => {
    const file = key.slice(key.lastIndexOf("/") + 1)
    const raw = text.replace(HEADER, "")
    const source = /^# Source: \S+ (\S+)$/m.exec(text)?.[1] ?? file
    return [file, { file, source, raw, config: YAML.parse(raw) as ServiceConfig }]
  }),
)

/** What the profile picker shows of each file. */
export function decoyList(): DecoyInfo[] {
  return [...DECOYS.values()].map(({ file, source, config }) => ({
    file,
    source,
    protocol: config.protocol,
    address: config.address,
    description: config.description ?? "",
    ftp: config.ftp?.passivePorts ? { passivePorts: config.ftp.passivePorts } : undefined,
  }))
}
