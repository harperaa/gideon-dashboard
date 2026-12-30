// The files of the OTX integration in the data directory, all 0600.
import { createHmac, randomBytes } from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import { isSeen, type SeenLists } from "../owner-check"
import { inDataDir, readFile, removeUnfinished, writePrivate } from "../private-file"

/** The API key and nothing else. It is read by ./client only. */
export const KEY_FILE = "otx.key"
const SETTINGS_FILE = "otx.json"
/** What was looked up. A purge store: see ../purge-stores. */
export const COUNTS_FILE = "otx-counts.json"
/** What was shared (../share/ledger). A purge store too. */
export const LEDGER_FILE = "shared.json"
/** For the marks in that record. Random, and made with the first of them. */
export const MARKS_KEY_FILE = "shared.key"

export const countsFile = () => inDataDir(COUNTS_FILE)

// ---- The key ----

/** What can stand in a header. Nothing is trimmed: a line break is a mistake to hear about. */
export const isKey = (v: unknown): v is string => typeof v === "string" && /^[\x21-\x7e]{8,256}$/.test(v)

export const isPulseId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{24}$/.test(v)

/** Null when none is set. Throws when the file is damaged. */
export function readKey(): string | null {
  const text = readFile(inDataDir(KEY_FILE))
  if (text !== null && !isKey(text)) throw new Error("not a key")
  return text
}

// ---- Settings ----

export interface Settings {
  seen: SeenLists
  /** OTX refused the key. */
  paused: boolean
}

/** Null when there are none. Throws when they are damaged. */
export function readSettings(): Settings | null {
  const text = readFile(inDataDir(SETTINGS_FILE))
  if (text === null) return null
  const v = JSON.parse(text) as Settings | null
  if (typeof v?.paused !== "boolean" || !isSeen(v.seen)) throw new Error("not settings")
  return v
}
export const writeSettings = ({ seen, paused }: Settings) => writePrivate(inDataDir(SETTINGS_FILE), JSON.stringify({ version: 1, seen, paused }))

/** The settings go first: a key without them is not used. */
export function saveKey(key: string, settings: Settings) {
  removeUnfinished(inDataDir(KEY_FILE))
  writeSettings(settings)
  writePrivate(inDataDir(KEY_FILE), key)
}
export function deleteKey() {
  for (const name of [KEY_FILE, SETTINGS_FILE]) {
    removeUnfinished(inDataDir(name))
    fs.rmSync(inDataDir(name), { force: true })
  }
}

/** When the server starts, before anything here writes. A key that a crash left behind must not outlive its removal. */
export function cleanUp() {
  for (const name of [KEY_FILE, SETTINGS_FILE, COUNTS_FILE, LEDGER_FILE, MARKS_KEY_FILE]) removeUnfinished(inDataDir(name))
}

/**
 * A keyed hash that tells whether `text` is the same as before, and nothing else about it. Each
 * `record` has marks of its own, so they don't say which ones belong together either. Throws when
 * the file is damaged: with another key, nothing would ever be the same again.
 */
export function markOf(purpose: "account" | "name" | "values" | "key", record: string, text: string): string {
  const file = inDataDir(MARKS_KEY_FILE)
  let key = readFile(file)
  if (key === null) writePrivate(file, (key = randomBytes(32).toString("hex")))
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("not a key")
  return createHmac("sha256", Buffer.from(key, "hex")).update([purpose, record, text].join("\0")).digest("base64url")
}

/** Whether the key is still the one that `mark` of this record was made with. Without the file it isn't, and none is made. */
export function isSameKey(record: string, mark: string): boolean {
  try {
    return fs.existsSync(inDataDir(MARKS_KEY_FILE)) && markOf("key", record, "") === mark
  } catch {
    return false
  }
}

/** OTX may write an address in another way than it got it. */
export const commonForm = (value: string) => (net.isIPv6(value) ? new net.SocketAddress({ address: value.split("%")[0], family: "ipv6" }).address : value.toLowerCase())
/** All that is in a pulse, as one text: the same for the same values in any order and form. */
export const allOf = (values: Iterable<string>) => JSON.stringify(Array.from(values, commonForm).sort())