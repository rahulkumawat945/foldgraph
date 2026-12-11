import { promises as fs } from 'node:fs'

/**
 * The small filesystem surface the executor needs. Production uses the Node
 * implementation below; tests wrap it to simulate `EXDEV`, `EBUSY`, copy
 * failures, and partial batches without touching real user directories.
 */

export interface StatsLike {
  isFile(): boolean
  isDirectory(): boolean
  isSymbolicLink(): boolean
  size: number
  mtimeMs: number
  dev: number
}

export interface CopyOptionsLike {
  recursive?: boolean
  dereference?: boolean
  errorOnExist?: boolean
  force?: boolean
}

export interface OperationsFs {
  rename(from: string, to: string): Promise<void>
  cp(from: string, to: string, options: CopyOptionsLike): Promise<void>
  mkdir(target: string, options?: { recursive?: boolean }): Promise<unknown>
  rm(target: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>
  rmdir(target: string): Promise<void>
  lstat(target: string): Promise<StatsLike>
  stat(target: string): Promise<StatsLike>
  readdir(target: string): Promise<string[]>
}

export const nodeOperationsFs: OperationsFs = {
  rename: (from, to) => fs.rename(from, to),
  cp: (from, to, options) => fs.cp(from, to, options),
  mkdir: (target, options) => fs.mkdir(target, options),
  rm: (target, options) => fs.rm(target, options),
  rmdir: (target) => fs.rmdir(target),
  lstat: (target) => fs.lstat(target),
  stat: (target) => fs.stat(target),
  readdir: (target) => fs.readdir(target)
}
