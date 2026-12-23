export type ErrorCode =
  | "unauthenticated"
  | "forbidden"
  | "not_found"
  | "invalid_input"
  | "conflict"
  | "internal";

const STATUS = {
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  invalid_input: 422,
  conflict: 409,
  internal: 500,
} as const satisfies Record<ErrorCode, number>;

/** An error that is safe to show the caller. `hint` tells an agent what to do next. */
export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly hint?: string,
    readonly issues?: { path: string; message: string }[],
  ) {
    super(message);
    this.name = "AppError";
  }

  get status() {
    return STATUS[this.code];
  }

  toJSON() {
    return { error: this.code, message: this.message, hint: this.hint, issues: this.issues };
  }
}

/** Anything unexpected becomes a generic error, so internals never leak to a caller. */
export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  console.error(err);
  return new AppError("internal", "Something went wrong on the server.", "Do not retry automatically.");
}
