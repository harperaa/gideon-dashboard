import { NextResponse } from "@/lib/server/response"
import { InvalidSpec, NoSpec, openSpec } from "@/lib/server/infra"
import { errorText, maskIssues, maskTree, settingKind } from "@/lib/server/mask"

/** One saved spec, for the composer. */
export async function GET(_: Request, { params }: { params: Promise<{ file: string }> }) {
  try {
    const { spec, ...opened } = await openSpec((await params).file)
    return NextResponse.json({ ...opened, spec: maskTree(spec, settingKind) })
  } catch (e) {
    const issues = e instanceof InvalidSpec ? { issues: maskIssues(e.issues) } : {}
    return NextResponse.json({ error: errorText(e), ...issues }, { status: e instanceof NoSpec ? 404 : 400 })
  }
}
