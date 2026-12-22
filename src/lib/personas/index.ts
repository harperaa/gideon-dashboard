import YAML from "yaml"
import type { PersonaInfo } from "./types"

// gideon's built-in personas, bundled only to preview them: gideon reads its own copy.
// Each file starts with comment lines naming its path and commit in
// github.com/harperaa/gideon; the rest is the upstream file. See lib/decoys/index.ts
// for why this is not `import: "default"`.
const FILES = import.meta.glob<{ default: string }>("./builtin/*.yaml", { query: "?raw", eager: true })

interface PersonaFile {
  company: string
  domain: string
  description: string
  os: string
  hostnamePattern: string
  hostRole: string
  versions: PersonaInfo["versions"]
}

/** The built-in personas by id, in gideon's (alphabetical) order. */
export const PERSONAS: ReadonlyMap<string, PersonaInfo> = new Map(
  Object.entries(FILES)
    .map(([key, { default: text }]): [string, PersonaInfo] => {
      const id = key.slice(key.lastIndexOf("/") + 1, -".yaml".length)
      const { company, domain, description, os, hostnamePattern, hostRole, versions } = YAML.parse(text) as PersonaFile
      const hostname = hostnamePattern.replaceAll("{role}", hostRole)
      return [id, { id, company, domain, description, os, hostname, fqdn: `${hostname}.${domain}`, versions }]
    })
    .sort(([a], [b]) => (a < b ? -1 : 1)),
)
