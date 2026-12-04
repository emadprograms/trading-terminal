/**
 * Error raised by trade API calls.
 * `status` is the HTTP status code, or `undefined` when no HTTP response was
 * received at all (network error, timeout, blocked request) - i.e. the outcome
 * of the request on the broker side is unknown.
 *
 * Lives in its own module so both the HTTP client and the trade API can use it
 * without importing each other.
 */
export class TradeApiError extends Error {
  readonly status?: number;
  /** Set when the status alone does not tell: the broker may have acted despite this error. */
  readonly outcomeUnknown: boolean;

  constructor(message: string, status?: number, options: { outcomeUnknown?: boolean } = {}) {
    super(message);
    this.name = 'TradeApiError';
    this.status = status;
    this.outcomeUnknown = options.outcomeUnknown ?? false;
  }
}

/**
 * True when an HTTP status (or the lack of one) does not tell whether the request was executed:
 * no response, 408, or any 5xx (a gateway may already have forwarded it upstream).
 */
export function isUnknownStatus(status: number | undefined): boolean {
  return status === undefined || status === 408 || status >= 500;
}

/** True for a trade API error that does not say whether the broker executed the request. */
export function isUnconfirmed(error: unknown): boolean {
  return error instanceof TradeApiError && (error.outcomeUnknown || isUnknownStatus(error.status));
}

/** The fallback counter-order of a close failed. It says nothing about the deal being closed. */
export class CounterOrderError extends TradeApiError {
  constructor(message: string, status?: number, options: { outcomeUnknown?: boolean } = {}) {
    super(message, status, options);
    this.name = 'CounterOrderError';
  }
}

/**
 * A request answered 401 that was deliberately NOT re-sent after re-login, because the account it
 * was meant for could not be confirmed active. The server refused the original attempt, so this is
 * a definite failure (status 401), never an unknown outcome.
 */
export class AccountNotConfirmedError extends TradeApiError {
  constructor(message: string) {
    super(message, 401);
    this.name = 'AccountNotConfirmedError';
  }
}
