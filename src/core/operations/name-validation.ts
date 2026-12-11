/**
 * The platform validator moved to `src/shared/name-validation.ts` so the
 * sandboxed renderer can validate rename/new-folder input as the user types.
 * This module stays as the core's local import path; behaviour is unchanged.
 */

export {
  validateName,
  isValidName,
  utf8ByteLength,
  WINDOWS_RESERVED_NAMES
} from '../../shared/name-validation'
export type { NameValidationOptions, NameValidationResult } from '../../shared/name-validation'
