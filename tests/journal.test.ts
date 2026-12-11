import { promises as fs } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Journal, type JournalRecordInput } from '../src/core/operations'

describe('journal', () => {
  let directory: string
  let filePath: string

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'foldgraph-journal-test-'))
    filePath = path.join(directory, 'journal.jsonl')
  })

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  const record = (source: string, overrides: Partial<JournalRecordInput> = {}): JournalRecordInput => ({
    actor: 'user',
    action: 'apply',
    planId: 'plan-1',
    undoToken: 'token-1',
    operation: { op: 'move', source, destinationDir: '/tmp' },
    source,
    destination: `/tmp/${source}`,
    result: 'success',
    error: null,
    ...overrides
  })

  const exists = async (targetPath: string): Promise<boolean> => {
    try {
      await fs.stat(targetPath)
      return true
    } catch {
      return false
    }
  }

  it('reads newest-first and filters by since and limit', async () => {
    let clock = Date.parse('2026-01-01T00:00:00.000Z')
    const journal = new Journal({ filePath, now: () => clock })

    await journal.append(record('a'))
    clock += 1000
    await journal.append(record('b'))
    clock += 1000
    await journal.append(record('c'))

    const all = await journal.read()
    expect(all.map((entry) => entry.source)).toEqual(['c', 'b', 'a'])
    expect(all.every((entry) => entry.actor === 'user')).toBe(true)

    const since = await journal.read({ since: '2026-01-01T00:00:01.000Z' })
    expect(since.map((entry) => entry.source)).toEqual(['c', 'b'])

    const limited = await journal.read({ limit: 2 })
    expect(limited.map((entry) => entry.source)).toEqual(['c', 'b'])
  })

  it('resumes reading records written by an earlier journal instance', async () => {
    const writer = new Journal({ filePath })
    await writer.append(record('persisted'))

    const reader = new Journal({ filePath })
    const records = await reader.read()
    expect(records.map((entry) => entry.source)).toEqual(['persisted'])
  })

  it('rotates to journal.1.jsonl and keeps the newest records readable', async () => {
    const journal = new Journal({ filePath, maxBytes: 600 })

    for (const source of ['a', 'b', 'c', 'd', 'e']) {
      await journal.append(record(source))
    }

    expect(await exists(journal.rotatedPath)).toBe(true)
    expect(path.basename(journal.rotatedPath)).toBe('journal.1.jsonl')
    expect(await exists(filePath)).toBe(true)

    const records = await journal.read()
    expect(records.length).toBeGreaterThanOrEqual(2)
    expect(records.length).toBeLessThan(5)
    expect(records[0].source).toBe('e')
  })

  it('skips corrupt and partial lines without losing valid records', async () => {
    const first = { ...record('ok-1'), timestamp: '2026-01-01T00:00:00.000Z' }
    const second = { ...record('ok-2'), timestamp: '2026-01-01T00:00:01.000Z' }
    await fs.writeFile(
      filePath,
      [
        JSON.stringify(first),
        'this is not json',
        '{"truncated":',
        JSON.stringify(second),
        ''
      ].join('\n'),
      'utf8'
    )

    const journal = new Journal({ filePath })
    const records = await journal.read()
    expect(records.map((entry) => entry.source)).toEqual(['ok-2', 'ok-1'])
  })

  it('returns an empty list when no journal exists', async () => {
    const journal = new Journal({ filePath: path.join(directory, 'missing', 'journal.jsonl') })
    await expect(journal.read()).resolves.toEqual([])
  })
})
