import { NextRequest, NextResponse } from "@/lib/server/response"
import { DECOYS } from "@/lib/decoys"
import { st } from "@/lib/server/lang"

/** One file of the bundled decoy pack. Its secrets are synthetic, so nothing is hidden. */
export async function GET(_: NextRequest, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params
  const decoy = DECOYS.get(file)
  if (!decoy) return NextResponse.json({ error: st("诱饵包中没有 {file}", { file }) }, { status: 404 })
  return NextResponse.json({ file, source: decoy.source, config: decoy.config })
}
