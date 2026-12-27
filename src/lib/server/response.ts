// What the API routes answer with, in place of next/server. Every JSON answer goes through
// NextResponse.json here, which masks what ./always-mask lists: the one place for it, so
// that a new route or view needs no code of its own. tests/always-mask-routes.test.ts
// checks that no route goes around it.
import { NextResponse as Base } from "next/server"
import { maskOut } from "./always-mask"

export { connection, NextRequest } from "next/server"

export class NextResponse<Body = unknown> extends Base<Body> {
  static override json<T>(body: T, init?: ResponseInit) {
    return Base.json(maskOut(body), init)
  }
}
