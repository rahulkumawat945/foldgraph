import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { JournalQuery, JournalRecord, JournalRecordInput } from './types'

/**
 * Append-only JSONL audit trail.
 *
 * The file path is injected (`app.getPath('userData')/journal.jsonl` in main)
 * so the core stays Electron-free. Rotation keeps one previous file
 * (`journal.1.jsonl`) and caps the active file near 5 MB. Reads tolerate a
 * truncated or corrupt line so a crash mid-append never breaks the journal.
 */

export const DEFAULT_JOURNAL_MAX_BYTES = 5 * 1024 * 1024

export interface JournalOptions {
  filePath: string
  /** Rotation threshold in bytes. Defaults to 5 MB; tests shrink it. */
  maxBytes?: number
  /** Epoch milliseconds clock. Defaults to `Date.now`. */
  now?: () => number
}

function rotatedPathFor(filePath: string): string {
  const directory = path.dirname(filePath)
  const base = path.basename(filePath)
  if (base.endsWith('.jsonl')) {
    return path.join(directory, `${base.slice(0, -'.jsonl'.length)}.1.jsonl`)
  }
  return `${filePath}.1`
}

function isJournalRecord(value: unknown): value is JournalRecord {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return (
    typeof record.timestamp === 'string' &&
    typeof record.planId === 'string' &&
    typeof record.undoToken === 'string' &&
    (record.actor === 'user' || record.actor === 'automation') &&
    typeof record.operation === 'object' &&
    record.operation !== null
  )
}

function parseLines(text: string): JournalRecord[] {
  const records: JournalRecord[] = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (isJournalRecord(parsed)) records.push(parsed)
    } catch {
      // A crash can leave a partial line; skip it and keep the rest.
    }
  }
  return records
}

async function readText(filePath: string): Promise<string> {
  try {
    return await fs.readFile(filePath, 'utf8')
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return ''
    throw error
  }
}

function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as NodeJS.ErrnoException).code)
  }
  return ''
}

export class Journal {
  readonly filePath: string
  readonly rotatedPath: string
  private readonly maxBytes: number
  private readonly now: () => number

  constructor(options: JournalOptions) {
    this.filePath = options.filePath
    this.rotatedPath = rotatedPathFor(options.filePath)
    this.maxBytes = options.maxBytes !== undefined && options.maxBytes > 0 ? options.maxBytes : DEFAULT_JOURNAL_MAX_BYTES
    this.now = options.now ?? Date.now
  }

  /** Append one record. */
  async append(record: JournalRecordInput): Promise<void> {
    await this.appendMany([record])
  }

  /** Append a batch as one write so a batch journal can never be half-written. */
  async appendMany(records: JournalRecordInput[]): Promise<void> {
    if (records.length === 0) return
    await fs.mkdir(path.dirname(this.filePath), { recursive: true })

    const timestamp = new Date(this.now()).toISOString()
    const stamped = records.map((record) => ({ ...record, timestamp: record.timestamp ?? timestamp }))
    const payload = stamped.map((record) => `${JSON.stringify(record)}\n`).join('')
    const payloadBytes = Buffer.byteLength(payload, 'utf8')

    const currentSize = await this.currentSize()
    if (currentSize > 0 && currentSize + payloadBytes > this.maxBytes) {
      await this.rotate()
    }

    await fs.appendFile(this.filePath, payload, 'utf8')
  }

  /** Read newest-first, skipping corrupt lines and optionally filtering by time. */
  async read(query: JournalQuery = {}): Promise<JournalRecord[]> {
    const [oldText, currentText] = await Promise.all([
      readText(this.rotatedPath),
      readText(this.filePath)
    ])
    // Old file first: it is chronologically older than the active file.
    const records = [...parseLines(oldText), ...parseLines(currentText)]
    records.reverse()

    const since = query.since === undefined ? undefined : Date.parse(query.since)
    const filtered =
      since === undefined || Number.isNaN(since)
        ? records
        : records.filter((record) => {
            const at = Date.parse(record.timestamp)
            return Number.isNaN(at) ? false : at >= since
          })

    if (query.limit !== undefined && Number.isFinite(query.limit)) {
      const limit = Math.max(0, Math.floor(query.limit))
      return filtered.slice(0, limit)
    }
    return filtered
  }

  private async currentSize(): Promise<number> {
    try {
      return (await fs.stat(this.filePath)).size
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return 0
      throw error
    }
  }

  private async rotate(): Promise<void> {
    await fs.rm(this.rotatedPath, { force: true })
    try {
      await fs.rename(this.filePath, this.rotatedPath)
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error
    }
  }
}
