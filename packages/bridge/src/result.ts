/** An outcome that crosses the process boundary. Electron flattens a thrown error to
 * its message, so anything the page needs to tell apart travels as a value instead. */
export type Result<T, E = Failure> = { ok: true; value: T } | { ok: false; error: E }

/** A failure the page can show as it is. `detail` holds the raw output for a details view. */
export interface Failure<Code extends string = string> {
  code: Code
  message: string
  detail?: string
}

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value })
export const fail = <Code extends string>(
  code: Code,
  message: string,
  detail?: string,
): Result<never, Failure<Code>> => ({ ok: false, error: { code, message, ...(detail && { detail }) } })
