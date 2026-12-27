import { NextRequest, NextResponse } from "@/lib/server/response"
import { st } from "@/lib/server/lang"
import { guardOrigin } from "@/lib/server/guard"
import { deleteService, setServiceEnabled, writeService } from "@/lib/server/config"
import { errorText } from "@/lib/server/mask"
import { serviceView, unmaskService } from "@/lib/server/service-view"

type Ctx = { params: Promise<{ file: string }> }

function fail(e: unknown, used?: Map<string, string>) {
  return NextResponse.json({ error: errorText(e, used) }, { status: 400 })
}

export async function GET(_: NextRequest, { params }: Ctx) {
  try {
    const svc = await serviceView((await params).file)
    if (!svc) return NextResponse.json({ error: st("未找到服务") }, { status: 404 })
    return NextResponse.json(svc)
  } catch (e) {
    return fail(e)
  }
}

export async function PUT(req: NextRequest, { params }: Ctx) {
  const denied = guardOrigin(req)
  if (denied) return denied
  const used = new Map<string, string>()
  try {
    const { file } = await params
    const { config, raw } = await req.json()
    await writeService(file, unmaskService({ config, raw }, used))
    return NextResponse.json(await serviceView(file))
  } catch (e) {
    return fail(e, used)
  }
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const denied = guardOrigin(req)
  if (denied) return denied
  try {
    const { enabled } = await req.json()
    await setServiceEnabled((await params).file, Boolean(enabled))
    return NextResponse.json({ ok: true })
  } catch (e) {
    return fail(e)
  }
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const denied = guardOrigin(req, { json: false }) // no body
  if (denied) return denied
  try {
    await deleteService((await params).file)
    return NextResponse.json({ ok: true })
  } catch (e) {
    return fail(e)
  }
}
