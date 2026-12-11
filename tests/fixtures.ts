import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { probeCaseSensitivity } from '../src/core/path-safety'

/**
 * Temp-directory fixtures for the core tests. Every tree is created under
 * `fs.mkdtemp(os.tmpdir())` and removed by the caller in `afterEach`; tests
 * never read or write a real user folder.
 */

export const LARGE_FOLDER_FILE_COUNT = 1000

export interface FixtureOptions {
  /** Create the 1,000-file folder. Defaults to true. */
  largeFolder?: boolean
  /** Override the 1,000-file count (the truncation tests use the default). */
  largeFolderFileCount?: number
  /** chmod 000 folder; automatically skipped on Windows. Defaults to true. */
  unreadableFolder?: boolean
  /** Symlink loop and dangling symlink. Defaults to true. */
  symlinks?: boolean
  /** Case-only file pair when the temp volume is case-sensitive. Defaults to true. */
  caseOnlyPair?: boolean
}

export interface FixtureTree {
  root: string
  alpha: string
  nested: string
  deep: string
  beta: string
  spaces: string
  unicode: string
  rtl: string
  hiddenFolder: string
  hiddenFile: string
  visibleFile: string
  sorting: string
  packageFolder: string
  largeFolder: string
  loopA: string
  loopB: string
  brokenLink: string
  unreadableFolder: string | null
  /** True when the temp volume distinguishes `Report.txt` from `report.txt`. */
  caseSensitive: boolean
  caseOnlyPair: boolean
  symlinksCreated: boolean
  cleanup(): Promise<void>
}

async function writeFiles(directory: string, names: string[], contents = ''): Promise<void> {
  const batchSize = 100
  for (let start = 0; start < names.length; start += batchSize) {
    const batch = names.slice(start, start + batchSize)
    await Promise.all(batch.map((name) => writeFile(path.join(directory, name), contents, 'utf8')))
  }
}

export async function createFixtureTree(options: FixtureOptions = {}): Promise<FixtureTree> {
  const root = await mkdtemp(path.join(tmpdir(), 'foldgraph-fixture-'))
  const cleanup = async (): Promise<void> => {
    // Restore permissions so recursive removal can enter the unreadable folder.
    await chmod(path.join(root, 'unreadable'), 0o700).catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  }

  try {
    const alpha = path.join(root, 'alpha')
    const nested = path.join(alpha, 'nested')
    const deep = path.join(nested, 'deep')
    const beta = path.join(alpha, 'beta')
    await mkdir(deep, { recursive: true })
    await mkdir(beta, { recursive: true })
    await writeFile(path.join(deep, 'leaf.txt'), 'leaf', 'utf8')
    await writeFile(path.join(nested, 'note.md'), 'note', 'utf8')
    await writeFile(path.join(beta, 'inner file.txt'), 'inner', 'utf8')

    const spaces = path.join(root, 'spaces in name')
    await mkdir(spaces)
    await writeFile(path.join(spaces, 'inner file.txt'), 'space', 'utf8')

    const unicode = path.join(root, 'unicode-📁')
    await mkdir(unicode)
    await writeFile(path.join(unicode, 'café-🚀.txt'), 'unicode', 'utf8')

    const rtl = path.join(root, 'مجلد عربي')
    await mkdir(rtl)
    await writeFile(path.join(rtl, 'ملف.txt'), 'rtl', 'utf8')

    const hiddenFolder = path.join(root, '.hidden-folder')
    await mkdir(hiddenFolder)
    await writeFile(path.join(hiddenFolder, 'secret.txt'), 'hidden', 'utf8')
    const hiddenFile = path.join(root, '.hidden-file.txt')
    const visibleFile = path.join(root, 'visible.txt')
    await writeFile(hiddenFile, 'hidden', 'utf8')
    await writeFile(visibleFile, 'visible', 'utf8')

    const sorting = path.join(root, 'sorting')
    await mkdir(path.join(sorting, '10-folder'), { recursive: true })
    await mkdir(path.join(sorting, 'alpha'), { recursive: true })
    await mkdir(path.join(sorting, 'Beta'), { recursive: true })
    await writeFiles(sorting, ['file-2.txt', 'file-10.txt', 'File-1.txt'])

    const packageFolder = path.join(root, 'Sample.app')
    await mkdir(path.join(packageFolder, 'Contents', 'MacOS'), { recursive: true })
    await writeFile(path.join(packageFolder, 'Contents', 'Info.plist'), 'plist', 'utf8')

    const largeFolder = path.join(root, 'large')
    await mkdir(largeFolder)
    if (options.largeFolder ?? true) {
      const count = options.largeFolderFileCount ?? LARGE_FOLDER_FILE_COUNT
      const names = Array.from({ length: count }, (_, index) => `file-${String(index).padStart(4, '0')}.txt`)
      await writeFiles(largeFolder, names)
    }

    let symlinksCreated = false
    const loopA = path.join(root, 'loop-a')
    const loopB = path.join(root, 'loop-b')
    const brokenLink = path.join(root, 'broken-link')
    if (options.symlinks ?? true) {
      try {
        await symlink('loop-b', loopA)
        await symlink('loop-a', loopB)
        await symlink(path.join(root, 'missing-target'), brokenLink)
        symlinksCreated = true
      } catch {
        // Windows without Developer Mode cannot create symlinks; tests skip.
        symlinksCreated = false
      }
    }

    const unreadableFolder =
      (options.unreadableFolder ?? true) && process.platform !== 'win32' ? path.join(root, 'unreadable') : null
    if (unreadableFolder !== null) {
      await mkdir(unreadableFolder)
      await writeFile(path.join(unreadableFolder, 'child.txt'), 'child', 'utf8')
      await chmod(unreadableFolder, 0o000)
    }

    const caseSensitive = await probeCaseSensitivity(root)
    const wantsCasePair = options.caseOnlyPair ?? true
    const casePairDir = path.join(root, 'case-only')
    let caseOnlyPair = false
    if (wantsCasePair) {
      await mkdir(casePairDir)
      await writeFile(path.join(casePairDir, 'Report.txt'), 'upper', 'utf8')
      if (caseSensitive) {
        await writeFile(path.join(casePairDir, 'report.txt'), 'lower', 'utf8')
        caseOnlyPair = true
      }
    }

    return {
      root,
      alpha,
      nested,
      deep,
      beta,
      spaces,
      unicode,
      rtl,
      hiddenFolder,
      hiddenFile,
      visibleFile,
      sorting,
      packageFolder,
      largeFolder,
      loopA,
      loopB,
      brokenLink,
      unreadableFolder,
      caseSensitive,
      caseOnlyPair,
      symlinksCreated,
      cleanup
    }
  } catch (error) {
    await cleanup()
    throw error
  }
}
