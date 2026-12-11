import type { BranchApi } from '@shared/ipc-contract'

declare global {
  interface Window {
    /** The only API exposed by the sandboxed preload. */
    branch: BranchApi
  }
}

export {}
