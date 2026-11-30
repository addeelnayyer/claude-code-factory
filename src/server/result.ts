/** A change the server refused (502 when something it relies on, such as Claude Code, failed); `error` is shown to the user. */
export type Refusal = { ok: false; status: 400 | 404 | 409 | 502; error: string };

/** The outcome of a change that may be refused, carrying `T` when it went through. */
export type ChangeResult<T extends object = object> = ({ ok: true } & T) | Refusal;

export const refuse = (status: Refusal["status"], error: string): Refusal => ({ ok: false, status, error });
