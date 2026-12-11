import type { UndoRecord } from './types'

/**
 * In-memory undo registry keyed by token. A record keeps the original
 * operation list plus the completed steps in order, so undo can reverse them
 * and redo can re-plan the original batch. Bounded so a long session cannot
 * grow without limit.
 */

export const MAX_UNDO_RECORDS = 50

export class UndoStore {
  private readonly records = new Map<string, UndoRecord>()
  readonly max: number

  constructor(max: number = MAX_UNDO_RECORDS) {
    this.max = Math.max(1, Math.floor(max))
  }

  add(record: UndoRecord): void {
    this.records.delete(record.token)
    while (this.records.size >= this.max) {
      const oldest = this.records.keys().next()
      if (oldest.done === true) break
      this.records.delete(oldest.value)
    }
    this.records.set(record.token, record)
  }

  get(token: string): UndoRecord | undefined {
    return this.records.get(token)
  }

  delete(token: string): void {
    this.records.delete(token)
  }

  clear(): void {
    this.records.clear()
  }

  get size(): number {
    return this.records.size
  }

  values(): UndoRecord[] {
    return [...this.records.values()]
  }
}
