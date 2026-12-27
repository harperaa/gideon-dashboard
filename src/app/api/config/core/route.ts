import { connection, NextRequest, NextResponse } from "@/lib/server/response"
import { readCoreRedacted, writeCore } from "@/lib/server/config"
import { guardOrigin } from "@/lib/server/guard"
import { errorText, maskTree, maskValue, maskYaml, settingKind, unmaskTree, unmaskYaml } from "@/lib/server/mask"

// Both handlers answer with the redacted configuration: secrets never leave the host.
// What could identify the operator is masked on top of that (see lib/server/mask).

async function view() {
  const { config, raw, path, envKeys } = await readCoreRedacted()
  return {
    config: maskTree(config, (p) => settingKind(p.slice(1))),
    raw: maskYaml(raw, (p) => settingKind(p.slice(1))),
    path: maskValue(path, "path"),
    envKeys,
  }
}

export async function GET() {
  await connection() // always read the files at request time
  try {
    return NextResponse.json(await view())
  } catch (e) {
    return NextResponse.json({ error: errorText(e) }, { status: 500 })
  }
}

export async function PUT(req: NextRequest) {
  const denied = guardOrigin(req)
  if (denied) return denied
  const used = new Map<string, string>()
  try {
    const { config, raw } = await req.json()
    await writeCore(typeof raw === "string" ? { raw: unmaskYaml(raw, used) } : { config: unmaskTree(config, used) })
    return NextResponse.json(await view())
  } catch (e) {
    return NextResponse.json({ error: errorText(e, used) }, { status: 400 })
  }
}
