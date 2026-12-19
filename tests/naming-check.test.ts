import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

// Assembled so this file does not itself trip the check it tests.
const name = "beelze" + "bub"
const url = `https://github.com/haradakashiwa/${name}-dashboard`
const creditEn = `Based on [${name}-dashboard](${url}) by haradakashiwa.`
const creditZh = `基于 haradakashiwa 的 [${name}-dashboard](${url})。`
const script = path.resolve("scripts/check-naming.sh")

let base: string

beforeAll(() => {
  base = path.resolve(".tmp")
  fs.mkdirSync(base, { recursive: true })
  base = fs.mkdtempSync(path.join(base, "naming-"))
})

afterAll(() => fs.rmSync(base, { recursive: true, force: true }))

let n = 0
/** Runs the check in a fresh git repository holding `files` (tracked, uncommitted). */
function run(files: Record<string, string>) {
  const dir = path.join(base, String(n++))
  fs.mkdirSync(dir)
  for (const [f, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.writeFileSync(path.join(dir, f), content)
  }
  const git = (...args: string[]) => spawnSync("git", args, { cwd: dir, encoding: "utf8" })
  git("init", "-q")
  git("add", "-A")
  const r = spawnSync("sh", [script], { cwd: dir, encoding: "utf8" })
  return { code: r.status, out: r.stdout + r.stderr }
}

const readmes = {
  "README.md": `# Gideon Dashboard\n\nA dashboard.\n\n${creditEn}\n\nMore text.\n`,
  "README.zh-CN.md": `# Gideon Dashboard\n\n仪表盘。\n\n${creditZh}\n`,
}

describe("naming check", () => {
  it("passes on this repository", () => {
    const r = spawnSync("sh", [script], { encoding: "utf8" })
    expect(r.stdout + r.stderr).toContain("naming check OK")
    expect(r.status).toBe(0)
  })

  it("passes with exactly the two credit lines", () => {
    expect(run({ ...readmes, "src/a.ts": "export const x = 1\n" }).code).toBe(0)
  })

  it("fails on any other mention, in any case", () => {
    for (const extra of [name, name.toUpperCase() + "_DIR", `${name}.yaml`, `Some ${name[0].toUpperCase()}${name.slice(1)} Cloud`]) {
      const r = run({ ...readmes, "src/a.ts": `// ${extra}\n` })
      expect(r.code).toBe(1)
      expect(r.out).toContain("src/a.ts")
    }
  })

  it("fails on a second mention inside a README, even an altered credit line", () => {
    expect(run({ ...readmes, "README.md": readmes["README.md"] + `\nSee ${name}.\n` }).code).toBe(1)
    expect(run({ ...readmes, "README.md": readmes["README.md"].replace(creditEn, creditEn.replace(".", "!")) }).code).toBe(1)
  })

  it("fails when a credit line is in the wrong README", () => {
    expect(run({ "README.md": readmes["README.md"], "README.zh-CN.md": `${creditEn}\n` }).code).toBe(1)
  })

  it("fails when a README's credit line is missing or duplicated", () => {
    expect(run({ ...readmes, "README.zh-CN.md": "# Gideon Dashboard\n" }).code).toBe(1)
    expect(run({ ...readmes, "README.md": `${creditEn}\n${creditEn}\n` }).code).toBe(1)
  })

  it("ignores png and jpg files but not other binaries", () => {
    expect(run({ ...readmes, "docs/a.png": `\x89PNG\0${name}`, "docs/b.jpg": `\xff\xd8\0${name}` }).code).toBe(0)
    expect(run({ ...readmes, "public/c.ico": `\0\0${name}` }).code).toBe(1)
  })
})
