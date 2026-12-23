import { connection, NextRequest, NextResponse } from "next/server"
import { MAX_SPEC_BYTES } from "@/lib/infra/spec"
import { parseObject, readBounded } from "@/lib/server/analyst"
import { fail, guardOrigin } from "@/lib/server/guard"
import { InvalidSpec, readInfra, saveSpec, SpecExists } from "@/lib/server/infra"
import { st } from "@/lib/server/lang"

/** The saved specs, and what the composer needs to know about gideon. */
export async function GET() {
  await connection() // always read the files at request time
  try {
    return NextResponse.json(await readInfra())
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}

/** Saves a spec: { file, spec, overwrite? }. 409 when the file exists and overwriting it is not confirmed. */
export async function POST(req: NextRequest) {
  const denied = guardOrigin(req)
  if (denied) return denied
  const text = await readBounded(req.body, MAX_SPEC_BYTES).catch(() => "")
  if (text === null) return fail(st("请求过大"), 413)
  const body = parseObject(text)
  if (!body) return fail(st("请求无效"), 400)
  try {
    return NextResponse.json(await saveSpec(body))
  } catch (e) {
    const error = (e as Error).message
    if (e instanceof SpecExists) return NextResponse.json({ error, existing: e.file }, { status: 409 })
    return NextResponse.json({ error, ...(e instanceof InvalidSpec && { issues: e.issues }) }, { status: 400 })
  }
}
