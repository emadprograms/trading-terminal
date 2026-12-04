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
