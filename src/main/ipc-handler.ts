import type { IpcResult } from '@shared/types'
import { fail, IpcFailure, isTrustedSender, ok, type AllowedOrigins } from './security'

/**
 * The subset of Electron's `IpcMainInvokeEvent` the sender check needs. Keeping
 * it structural lets the validator be unit-tested without Electron.
 */
export interface IpcSenderFrame {
  url: string
  parent: unknown
}

export interface IpcSenderEvent {
  senderFrame: IpcSenderFrame | null
}

/**
 * Wrap an invoke handler so every request proves it came from the app's main
 * frame and every thrown error becomes a renderer-safe `IpcResult` failure.
 */
export function createInvokeHandler<TRequest, TResponse>(
  allowed: AllowedOrigins,
  handler: (request: TRequest) => TResponse | Promise<TResponse>
): (event: IpcSenderEvent, request: TRequest) => Promise<IpcResult<TResponse>> {
  return async (event, request) => {
    let trusted = false
    try {
      const frame = event.senderFrame
      trusted =
        frame !== null &&
        isTrustedSender(
          {
            url: frame.url,
            isMainFrame: frame.parent === null
          },
          allowed
        )
    } catch {
      // A destroyed frame can throw while its URL is read. Treat it as foreign.
      trusted = false
    }

    if (!trusted) {
      return fail(new IpcFailure('UNTRUSTED_SENDER', 'The request did not come from the FoldGraph window.'))
    }

    try {
      return ok(await handler(request))
    } catch (error) {
      return fail(error)
    }
  }
}
