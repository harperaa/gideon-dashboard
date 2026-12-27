import fs from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { findTactic, findTechnique, FRAMEWORKS, infoFor, tacticOrder } from "@/lib/attack/catalogue"
import { frameworkOf, isTacticId, isTechniqueId, MAX_CHOSEN, parentOf, parseIds, splitTechniques, withParent } from "@/lib/attack/ids"
import { techniquesOf } from "@/lib/analysis"
import { build, plain, print, shorten } from "../scripts/build-attack-data.mjs"
import { JS_URL, SCRIPT } from "./payloads"

const DIR = path.resolve(import.meta.dirname, "../src/lib/attack")

describe("technique and tactic IDs", () => {
  it.each(["T1105", "T1059.004", "AML.T0051", "AML.T0051.000"])("accepts the technique %s", (id) => {
    expect(isTechniqueId(id)).toBe(true)
    expect(isTacticId(id)).toBe(false)
  })
  it.each(["TA0002", "AML.TA0005"])("accepts the tactic %s", (id) => {
    expect(isTacticId(id)).toBe(true)
    expect(isTechniqueId(id)).toBe(false)
  })
  it.each(["", "T1", "t1105", " T1105", "T1105\n", "T1105.4", "T1105.0041", "T11050", "XAML.T0051", "AML-T0051", "AML.AML.T0051", "T1105/../x", "__proto__", "constructor", SCRIPT, JS_URL, null, undefined, 1105, ["T1105"], { id: "T1105" }])(
    "refuses %j, also in the lookup", (id) => {
      expect(isTechniqueId(id)).toBe(false)
      expect(isTacticId(id)).toBe(false)
      expect(findTechnique(id)).toBeNull()
      expect(findTactic(id)).toBeNull()
    })
  it("knows parents and frameworks", () => {
    expect(["T1059.004", "T1059", "AML.T0051.000", "AML.T0051"].map(parentOf)).toEqual(["T1059", null, "AML.T0051", null])
    expect(withParent("T1059.004")).toEqual(["T1059.004", "T1059"])
    expect(["T1059", "AML.T0051", "AML.TA0005"].map(frameworkOf)).toEqual(["attack", "atlas", "atlas"])
  })
  it("reads a URL parameter: valid IDs only, once each, and not without end", () => {
    expect(parseIds("T1105,T1059.004,T1105,nope,<b>", isTechniqueId)).toEqual(["T1105", "T1059.004"])
    for (const v of [null, "", ",", "TA0002"]) expect(parseIds(v, isTechniqueId)).toBeUndefined()
    const many = Array.from({ length: 300 }, (_, i) => `T${1000 + i}`).join(",")
    expect(parseIds(many, isTechniqueId)).toHaveLength(MAX_CHOSEN)
  })
  it("finds IDs in a text, but not within words, versions or addresses", () => {
    const ids = (s: string) => splitTechniques(s).filter((p) => p.id).map((p) => p.text)
    expect(ids("Uses T1059.004, then (T1105). Also AML.T0051.000.")).toEqual(["T1059.004", "T1105", "AML.T0051.000"])
    expect(ids("AT1105 T1105x T11051 T1105-b x-T1105 T1105.12.3 1.T1105")).toEqual([])
    for (const s of ["", "none", "T1105", "a T1105 b\nT1033"]) expect(splitTechniques(s).map((p) => p.text).join("")).toBe(s)
  })
  it("collects the valid IDs of several analyses", () => {
    const of = (Techniques: unknown) => ({ Analysis: { Techniques } })
    expect(techniquesOf([of(["T1105", JS_URL, 5]), of(["T1033", "T1105"]), of("T1082"), { Analysis: undefined }])).toEqual(["T1033", "T1105"])
    expect(techniquesOf([of([]), of([SCRIPT])])).toBeNull()
  })
})

describe("the bundled data", () => {
  it("records its versions and attribution, with the licences next to it", () => {
    expect(FRAMEWORKS.attack).toMatchObject({ label: "ATT&CK", version: "20.2", notice: expect.stringContaining("© 2026 The MITRE Corporation. This work is reproduced and distributed with the permission of The MITRE Corporation.") })
    expect(FRAMEWORKS.atlas).toMatchObject({ label: "ATLAS", version: "2026.12", notice: expect.stringContaining("Apache License, Version 2.0") })
    const licence = (f: string) => fs.readFileSync(path.join(DIR, f), "utf8")
    expect(licence("LICENSE-ATTACK.txt")).toContain("royalty-free license to use ATT&CK")
    expect(licence("LICENSE-ATLAS.txt")).toContain("Licensed under the Apache License")
    expect(licence("LICENSE-APACHE-2.0.txt")).toContain("TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION")
  })
  it("stays small", () => {
    expect(fs.statSync(path.join(DIR, "attack-data.json")).size).toBeLessThan(450_000)
  })
  it("has complete entries of plain text, each with its own page on MITRE's site", () => {
    for (const f of Object.values(FRAMEWORKS)) {
      expect(f.tactics.length).toBeGreaterThan(10)
      expect(f.techniques.length).toBeGreaterThan(200)
      for (const t of f.techniques) {
        expect(isTechniqueId(t.id), t.id).toBe(true)
        expect(frameworkOf(t.id)).toBe(f.key)
        expect(t.tactics.length, t.id).toBeGreaterThan(0)
        expect(t.tactics.every((x) => f.tactics.includes(x)), t.id).toBe(true)
        expect(t.text.length, t.id).toBeGreaterThan(20)
        expect(t.text.length, t.id).toBeLessThanOrEqual(301)
        expect(t.text, t.id).not.toMatch(/Citation:|\]\(|\[\[|<\/?\w+>|\n/)
        expect(t.parent).toBe(parentOf(t.id))
        expect(t.url).toBe(f.key === "attack" ? `https://attack.mitre.org/techniques/${t.id.replace(".", "/")}` : `https://atlas.mitre.org/techniques/${t.id}`)
      }
    }
  })
  it("finds a sub-technique with its parent's name and tactics", () => {
    expect(findTechnique("T1059.004")).toMatchObject({ name: "Unix Shell", fullName: "Command and Scripting Interpreter: Unix Shell", parent: "T1059", tactics: [{ id: "TA0002", name: "Execution" }] })
    expect(findTechnique("AML.T0051.000")).toMatchObject({ fullName: "LLM Prompt Injection: Direct", tactics: [{ id: "AML.TA0005", name: "Execution" }] })
    expect(findTactic("TA0002")?.name).toBe("Execution")
  })
  it("leaves out what is unknown or deprecated", () => {
    expect(findTechnique("T9999")).toBeNull()
    expect(findTechnique("T1108")).toBeNull() // Redundant Access: deprecated, nothing took its place
    expect(infoFor("AML.T9999").label).toBe("ATLAS")
  })
  it("finds the current technique for a revoked ID", () => {
    expect(findTechnique("T1562.001")).toMatchObject({ id: "T1685", name: "Disable or Modify Tools", url: "https://attack.mitre.org/techniques/T1685" })
    expect(findTechnique("T1562.002")).toMatchObject({ id: "T1685.001", parent: "T1685" })
    expect(findTechnique("T1685")?.id).toBe("T1685")
    const { revoked } = JSON.parse(fs.readFileSync(path.join(DIR, "attack-data.json"), "utf8")).attack as { revoked: { id: string; by: string }[] }
    const current = new Set(FRAMEWORKS.attack.techniques.map((t) => t.id))
    expect(revoked.length).toBeGreaterThan(100)
    expect(new Set(revoked.map((r) => r.id)).size).toBe(revoked.length)
    for (const { id, by } of revoked) {
      expect(isTechniqueId(id), id).toBe(true)
      expect([current.has(id), current.has(by)], id).toEqual([false, true])
    }
  })
  it("orders tactics as in the matrices, ATT&CK first", () => {
    const ids = ["AML.TA0002", "TA0040", "TA9999", "TA0043", "TA0002"]
    expect(ids.sort((a, b) => tacticOrder(a) - tacticOrder(b))).toEqual(["TA0043", "TA0002", "TA0040", "AML.TA0002", "TA9999"])
  })
})

describe("the build script", () => {
  it("turns MITRE's markdown into one line of plain text", () => {
    expect(plain("Uses [SSH](https://attack.mitre.org/techniques/T1021/004) and <code>sh</code>.(Citation: A B)[[ref-1]]\n\nOr  `x`")).toBe("Uses SSH and sh. Or x")
    expect(plain("The Domain Name System (DNS) is used")).toBe("The Domain Name System is used")
  })
  it("keeps the first sentence, and the second when it fits", () => {
    expect(shorten("One, e.g. This. Two. Three.")).toBe("One, e.g. This. Two.")
    expect(shorten(`One. B${"b".repeat(300)}.`)).toBe("One.")
    const long = shorten(`${"word ".repeat(100)}end.`)
    expect(long.length).toBeLessThanOrEqual(300)
    expect(long).toMatch(/word…$/)
  })

  const external = (id: string) => [{ source_name: "mitre-attack", external_id: id, url: `https://attack.mitre.org/${id}` }]
  const technique = (id: string, extra = {}) => ({
    type: "attack-pattern", id: `ap-${id}`, name: `Name ${id}`, description: "It does something.", external_references: external(id),
    kill_chain_phases: [{ kill_chain_name: "mitre-attack", phase_name: "execution" }], ...extra,
  })
  const stix = (version: string, ...techniques: object[]) => ({
    objects: [
      { type: "x-mitre-collection", x_mitre_version: version },
      { type: "x-mitre-matrix", tactic_refs: ["t1"] },
      { type: "x-mitre-tactic", id: "t1", name: "Execution", x_mitre_shortname: "execution", external_references: external("TA0002") },
      ...techniques,
    ],
  })
  const atlas = {
    collection: { version: "2026.12" }, matrix: { id: "m" }, tactics: { "AML.TA0005": { name: "Execution" } },
    techniques: { "AML.T0051": { id: "AML.T0051", name: "LLM Prompt Injection", description: "Text." } },
    relationships: { m: { sequences: [{ target: "AML.TA0005" }] }, "AML.T0051": { achieves: [{ target: "AML.TA0005" }] } },
  }
  it("drops revoked and deprecated techniques, sorts, and prints JSON", () => {
    const data = build(stix("20.2", technique("T1059.004"), technique("T1059"), technique("T1001", { revoked: true }), technique("T1002", { x_mitre_deprecated: true })), atlas)
    expect(data.attack.techniques.map((t: { id: string }) => t.id)).toEqual(["T1059", "T1059.004"])
    expect(data.attack.techniques[1]).toMatchObject({ parent: "T1059", tactics: ["TA0002"] })
    expect(JSON.parse(print(data))).toEqual(JSON.parse(JSON.stringify(data)))
  })
  it("follows MITRE's revoked-by links to a current technique, and drops those that don't reach one", () => {
    const old = { revoked: true }
    const by = (from: string, to: string, relationship_type = "revoked-by") => ({ type: "relationship", relationship_type, source_ref: `ap-${from}`, target_ref: `ap-${to}` })
    const data = build(stix("20.2",
      technique("T1059"), technique("T1002", { x_mitre_deprecated: true }),
      technique("T1020", old), by("T1020", "T1021"), technique("T1021", old), by("T1021", "T1059"), // a chain
      technique("T1010", old), by("T1010", "T1059"),
      technique("T1030", old), by("T1030", "T1059", "subtechnique-of"), // another kind of link
      technique("T1031", old), by("T1031", "T1002"), technique("T1032", old), by("T1032", "T9999"),
      technique("T1033", old), by("T1033", "T1034"), technique("T1034", old), by("T1034", "T1033"), // a loop
    ), atlas)
    expect(data.attack.revoked).toEqual([{ id: "T1010", by: "T1059" }, { id: "T1020", by: "T1059" }, { id: "T1021", by: "T1059" }])
    expect(JSON.parse(print(data))).toEqual(JSON.parse(JSON.stringify(data)))
  })
  it("refuses another version than the pinned one, and a sub-technique without its parent", () => {
    expect(() => build(stix("19.0", technique("T1059")), atlas)).toThrow("ATT&CK is 19.0")
    expect(() => build(stix("20.2", technique("T1059.004")), atlas)).toThrow("T1059.004 is incomplete")
  })
})
