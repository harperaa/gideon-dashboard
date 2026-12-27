// Generates src/lib/attack/attack-data.json: the names, tactics and short descriptions of
// every ATT&CK Enterprise and ATLAS technique, and copies the licences next to it. Run it by
// hand to move to newer releases; the output is committed, and nothing is fetched at runtime.
//
//   node scripts/build-attack-data.mjs
//
// Sources, pinned by release tag and SHA-256:
//   ATT&CK  https://github.com/mitre-attack/attack-stix-data  (ATT&CK terms of use)
//   ATLAS   https://github.com/mitre-atlas/atlas-data         (Apache License 2.0)
// To update: change the version, tag and year, run it, and put the hash it prints here.
//
// Downloads are kept in .tmp/attack (gitignored), so a second run needs no network.
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "yaml"

const ATTACK = { version: "20.2", year: 2026 }
const ATLAS = { version: "2026.12", year: 2026 }
const RAW = "https://raw.githubusercontent.com"
const SOURCES = {
  attack: {
    url: `${RAW}/mitre-attack/attack-stix-data/v${ATTACK.version}/enterprise-attack/enterprise-attack-${ATTACK.version}.json`,
    sha256: "3c1241303e9bac247574e1754c37cb0c21358b322fa95e6475c454c279b0a577",
  },
  atlas: {
    url: `${RAW}/mitre-atlas/atlas-data/v${ATLAS.version}/dist/v6/ATLAS-${ATLAS.version}.yaml`,
    sha256: "bfb8d17d7f9759a56e72cb036815c3d9d167e30d7f49c1165ca8ef1580e7ffe8",
  },
}
/** Copied as they are: both licences ask for a copy to come with the data. */
const LICENCES = {
  "LICENSE-ATTACK.txt": { url: `${RAW}/mitre-attack/attack-stix-data/v${ATTACK.version}/LICENSE.txt`, sha256: "738144f7fb054722a4ef9d3367c51710341dc12fc574c6ac3a41daaaecd8bf5e" },
  "LICENSE-ATLAS.txt": { url: `${RAW}/mitre-atlas/atlas-data/v${ATLAS.version}/LICENSE`, sha256: "fa6c92ab3dc75d41413884e8b38cc54cd4e72f4c8f68fc7e77824e48e3047d40" },
  "LICENSE-APACHE-2.0.txt": { url: "https://www.apache.org/licenses/LICENSE-2.0.txt", sha256: "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30" },
}

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const cache = path.join(root, ".tmp/attack")
const outDir = path.join(root, "src/lib/attack")

// ---- Text ----

/** Longest description; one sentence alone may be cut to it. */
const MAX_TEXT = 300

/** Markdown and citations to plain text, in one line. */
export const plain = (s) =>
  s
    .replace(/\(Citation:[^)]*\)/g, "")
    .replace(/\[\[[^\]]*\]\]/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/[`*]/g, "")
    // An abbreviation the short text never uses again: "Domain Name System (DNS)".
    .replace(/ \([A-Z][A-Za-z]{1,6}\)/g, "")
    .replace(/\s+/g, " ")
    .replace(/ ([.,;])/g, "$1")
    .trim()

/** The first sentence, and the second when both are short. */
export function shorten(description) {
  const sentences = []
  for (const part of plain(description).split(/(?<=[.!?]["”)]?) (?=[A-Z"“(])/)) {
    const last = sentences.at(-1)
    // Not the end of a sentence.
    if (last && /\b(?:e\.g|i\.e|etc|vs|cf|U\.S|Inc|No)\.$/.test(last)) sentences[sentences.length - 1] = `${last} ${part}`
    else sentences.push(part)
  }
  const [first = "", second] = sentences
  if (second && first.length + second.length < MAX_TEXT) return `${first} ${second}`
  // One long sentence is cut between words.
  return first.length <= MAX_TEXT ? first : `${first.slice(0, first.lastIndexOf(" ", MAX_TEXT - 1)).replace(/[,;:(]$/, "")}…`
}

// ---- The two frameworks ----

const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

function fromStix(bundle) {
  const collection = bundle.objects.find((o) => o.type === "x-mitre-collection")
  if (collection?.x_mitre_version !== ATTACK.version) throw new Error(`ATT&CK is ${collection?.x_mitre_version}, not ${ATTACK.version}`)
  const live = bundle.objects.filter((o) => !o.revoked && !o.x_mitre_deprecated)
  const ref = (o) => o.external_references.find((r) => r.source_name === "mitre-attack")
  // Each revoked technique and the one that took its place, which can be revoked itself. Without
  // a current one at the end, the ID is left out: it is unknown then, like a deprecated one.
  const patterns = new Map(bundle.objects.filter((o) => o.type === "attack-pattern").map((o) => [o.id, o]))
  const next = new Map(bundle.objects.filter((o) => o.type === "relationship" && o.relationship_type === "revoked-by").map((r) => [r.source_ref, r.target_ref]))
  const current = (o) => {
    for (const seen = new Set(); o?.revoked && !seen.has(o); o = patterns.get(next.get(o.id))) seen.add(o)
    return o && !o.revoked && !o.x_mitre_deprecated ? o : null
  }
  const revoked = [...patterns.values()].filter((o) => o.revoked && current(o)).map((o) => ({ id: ref(o).external_id, by: ref(current(o)).external_id }))
  const tacticObjects = new Map(live.filter((o) => o.type === "x-mitre-tactic").map((o) => [o.id, o]))
  const matrix = live.find((o) => o.type === "x-mitre-matrix")
  const order = matrix.tactic_refs.map((id) => tacticObjects.get(id))
  const idOf = new Map(order.map((o) => [o.x_mitre_shortname, ref(o).external_id]))
  return {
    revoked: revoked.sort(byId),
    tactics: order.map((o) => ({ id: ref(o).external_id, name: o.name, url: ref(o).url })),
    techniques: live
      .filter((o) => o.type === "attack-pattern")
      .map((o) => {
        const { external_id: id, url } = ref(o)
        const phases = new Set(o.kill_chain_phases.filter((p) => p.kill_chain_name === "mitre-attack").map((p) => idOf.get(p.phase_name)))
        return { id, name: o.name, tactics: [...idOf.values()].filter((t) => phases.has(t)), text: shorten(o.description), url }
      })
      .sort(byId),
  }
}

function fromAtlas(data) {
  if (data.collection.version !== ATLAS.version) throw new Error(`ATLAS is ${data.collection.version}, not ${ATLAS.version}`)
  const url = (kind, id) => `https://atlas.mitre.org/${kind}/${id}`
  const targets = (id, type) => (data.relationships[id]?.[type] ?? []).map((r) => r.target)
  const order = targets(data.matrix.id, "sequences")
  // Format 6 has no such flags; kept in case a later one marks what earlier formats removed.
  const live = Object.values(data.techniques).filter((o) => !o.deprecated && !o.revoked)
  return {
    tactics: order.map((id) => ({ id, name: data.tactics[id].name, url: url("tactics", id) })),
    techniques: live
      .map(({ id, name, description }) => {
        const own = new Set(targets(id, "achieves"))
        return { id, name, tactics: order.filter((t) => own.has(t)), text: shorten(description), url: url("techniques", id) }
      })
      .sort(byId),
  }
}

/** The dataset, from the two parsed sources. */
export function build(stix, atlas) {
  const frameworks = {
    attack: {
      name: "MITRE ATT&CK Enterprise",
      version: ATTACK.version,
      source: "https://github.com/mitre-attack/attack-stix-data",
      notice: `© ${ATTACK.year} The MITRE Corporation. This work is reproduced and distributed with the permission of The MITRE Corporation.`,
      ...fromStix(stix),
    },
    atlas: {
      name: "MITRE ATLAS",
      version: ATLAS.version,
      source: "https://github.com/mitre-atlas/atlas-data",
      notice: `Copyright 2021-${ATLAS.year} MITRE. Licensed under the Apache License, Version 2.0. Descriptions are shortened.`,
      ...fromAtlas(atlas),
    },
  }
  for (const [key, f] of Object.entries(frameworks)) {
    const ids = new Set(f.techniques.map((t) => t.id))
    for (const t of f.techniques) {
      // T1059.004 -> T1059, AML.T0051.000 -> AML.T0051
      const parent = /^(.*T\d{4})\.\d{3}$/.exec(t.id)?.[1]
      if (parent) t.parent = parent
      if ((parent && !ids.has(parent)) || !t.tactics.length || !t.name || !t.text) throw new Error(`${key}: ${t.id} is incomplete`)
    }
  }
  return frameworks
}

/** JSON with a line per tactic, technique and revoked ID, so that updates can be reviewed. */
export function print(frameworks) {
  const lines = (list) => `[\n${list.map((x) => `      ${JSON.stringify(x)}`).join(",\n")}\n    ]`
  const body = Object.entries(frameworks).map(([key, { revoked, tactics, techniques, ...about }]) => {
    const fields = Object.entries(about).map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)}`)
    return `  ${JSON.stringify(key)}: {\n${[...fields, ...(revoked ? [`    "revoked": ${lines(revoked)}`] : []), `    "tactics": ${lines(tactics)}`, `    "techniques": ${lines(techniques)}`].join(",\n")}\n  }`
  })
  return `{\n${body.join(",\n")}\n}\n`
}

// ---- Files ----

async function load({ url, sha256 }) {
  const file = path.join(cache, path.basename(new URL(url).pathname) + `.${createHash("sha256").update(url).digest("hex").slice(0, 8)}`)
  if (!fs.existsSync(file)) {
    console.log(`fetching ${url}`)
    const res = await fetch(url)
    if (!res.ok) throw new Error(`${url}: ${res.status}`)
    fs.mkdirSync(cache, { recursive: true })
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()))
  }
  const data = fs.readFileSync(file)
  const found = createHash("sha256").update(data).digest("hex")
  if (found !== sha256) throw new Error(`${url}\n  has SHA-256 ${found}\n  expected     ${sha256 || "(none yet)"}`)
  return data
}

async function main() {
  const loaded = await Promise.allSettled([...Object.values(SOURCES), ...Object.values(LICENCES)].map(load))
  const failed = loaded.filter((r) => r.status === "rejected")
  if (failed.length) throw new Error(failed.map((r) => r.reason.message).join("\n"))
  const [stix, atlas, ...licences] = loaded.map((r) => r.value)
  const frameworks = build(JSON.parse(stix.toString("utf8")), parse(atlas.toString("utf8")))
  fs.mkdirSync(outDir, { recursive: true })
  const out = path.join(outDir, "attack-data.json")
  fs.writeFileSync(out, print(frameworks))
  Object.keys(LICENCES).forEach((name, i) => fs.writeFileSync(path.join(outDir, name), licences[i]))
  for (const f of Object.values(frameworks)) console.log(`${f.name} ${f.version}: ${f.tactics.length} tactics, ${f.techniques.length} techniques, ${f.revoked?.length ?? 0} revoked IDs`)
  console.log(`${fs.statSync(out).size} bytes -> ${path.relative(root, out)}`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e.message)
    process.exit(1)
  })
}
