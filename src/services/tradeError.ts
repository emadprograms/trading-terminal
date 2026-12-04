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

  constructor(message: string, status?: number) {
    super(message);
    this.name = 'TradeApiError';
    this.status = status;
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
