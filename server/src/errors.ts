export type ErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'VALIDATION_FAILED'
  | 'PRECHECK_FAILED'
  | 'BAD_REQUEST'
  | 'RATE_LIMITED'
  | 'INTERNAL'

export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message)
    this.name = 'AppError'
  }
}

export function notFound(message: string): AppError {
  return new AppError('NOT_FOUND', 404, message)
}

export function conflict(message: string): AppError {
  return new AppError('CONFLICT', 409, message)
}

export function badRequest(message: string, details?: unknown): AppError {
  return new AppError('BAD_REQUEST', 400, message, details)
}
