/** Base class for errors raised by providers. Messages must never contain tokens or secrets. */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

/** The refresh token was revoked/expired, or consent is missing. The user must re-authenticate. */
export class ProviderAuthError extends ProviderError {
  constructor(
    message: string,
    /** Optional provider-specific hint shown in the re-auth prompt. */
    readonly hint?: string,
  ) {
    super(message, 401);
    this.name = 'ProviderAuthError';
  }
}

/** The provider asked us to slow down. */
export class RateLimitError extends ProviderError {
  constructor(
    message: string,
    readonly retryAfterMs: number,
  ) {
    super(message, 429);
    this.name = 'RateLimitError';
  }
}

/** The incremental sync cursor is no longer valid; a full resync is required. */
export class CursorExpiredError extends ProviderError {
  constructor(message = 'Sync cursor expired') {
    super(message, 410);
    this.name = 'CursorExpiredError';
  }
}

/** The provider has no OAuth credentials configured in Settings. */
export class ProviderNotConfiguredError extends Error {
  constructor(providerName: string) {
    super(`${providerName} is not configured. Add its OAuth credentials in Settings → Providers.`);
    this.name = 'ProviderNotConfiguredError';
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
