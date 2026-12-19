import { ProviderAuthError, ProviderError, RateLimitError } from './errors.js';

export interface RetryOptions {
  retries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Overridable for tests. */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}

export function backoffDelay(attempt: number, baseMs: number, maxMs: number): number {
  const exp = Math.min(maxMs, baseMs * 2 ** attempt);
  return Math.round(exp / 2 + Math.random() * (exp / 2));
}

/**
 * fetch() with exponential backoff for 429, 5xx and network failures.
 * Honors Retry-After. After the last retry, a 429 becomes a RateLimitError so
 * the sync engine can postpone the account instead of hammering the API.
 */
export async function fetchWithRetry(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  options: RetryOptions = {},
): Promise<Response> {
  const { retries = 4, baseDelayMs = 500, maxDelayMs = 30_000, sleep = defaultSleep } = options;
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    let response: Response;
    try {
      response = await fetchFn(url, init);
    } catch (err) {
      lastError = err;
      if (attempt === retries) break;
      await sleep(backoffDelay(attempt, baseDelayMs, maxDelayMs));
      continue;
    }
    if (response.status === 429 || response.status >= 500) {
      const retryAfter = parseRetryAfter(response.headers.get('retry-after'));
      if (attempt === retries) {
        if (response.status === 429) {
          throw new RateLimitError('Rate limited by provider', retryAfter ?? 60_000);
        }
        return response;
      }
      await response.body?.cancel().catch(() => undefined);
      await sleep(
        Math.min(maxDelayMs, retryAfter ?? backoffDelay(attempt, baseDelayMs, maxDelayMs)),
      );
      continue;
    }
    return response;
  }
  throw new ProviderError(
    `Network error: ${lastError instanceof Error ? lastError.message : 'request failed'}`,
  );
}

/** Reads an error body and turns it into a ProviderError without leaking request details. */
export async function toProviderError(response: Response, context: string): Promise<ProviderError> {
  let detail = '';
  try {
    const text = await response.text();
    try {
      const json = JSON.parse(text) as {
        error?: { message?: string } | string;
        error_description?: string;
      };
      if (typeof json.error === 'object' && json.error?.message) detail = json.error.message;
      else if (json.error_description) detail = json.error_description;
      else if (typeof json.error === 'string') detail = json.error;
    } catch {
      detail = text.slice(0, 200);
    }
  } catch {
    // ignore
  }
  const message = `${context} failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}`;
  if (response.status === 401) return new ProviderAuthError(message);
  if (response.status === 429) return new RateLimitError(message, 60_000);
  return new ProviderError(message, response.status);
}

/** Runs async tasks with a concurrency limit, preserving input order in the result. */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T);
    }
  });
  await Promise.all(workers);
  return results;
}

export interface AuthorizedRequest {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  /** Human-readable operation name used in error messages. */
  context: string;
  /** Status codes returned to the caller instead of thrown (e.g. 404). */
  allowStatus?: number[];
  retry?: RetryOptions;
}

interface TokenSource {
  ctx: { fetch: typeof fetch };
  getAccessToken(forceRefresh?: boolean): Promise<string>;
}

/**
 * Calls a provider API with a bearer token. Retries 429/5xx with backoff,
 * refreshes the token once on 401, and maps failures to typed errors.
 */
export async function authorizedRequest(
  session: TokenSource,
  url: string,
  req: AuthorizedRequest,
): Promise<Response> {
  const send = async (token: string) => {
    const headers: Record<string, string> = { authorization: `Bearer ${token}`, ...req.headers };
    let body: string | undefined;
    if (req.body !== undefined) {
      if (typeof req.body === 'string') body = req.body;
      else {
        body = JSON.stringify(req.body);
        headers['content-type'] ??= 'application/json';
      }
    }
    return fetchWithRetry(
      session.ctx.fetch,
      url,
      { method: req.method ?? 'GET', headers, ...(body !== undefined ? { body } : {}) },
      req.retry,
    );
  };

  let response = await send(await session.getAccessToken());
  if (response.status === 401) {
    await response.body?.cancel().catch(() => undefined);
    response = await send(await session.getAccessToken(true));
  }
  if (response.ok || req.allowStatus?.includes(response.status)) return response;

  // Some APIs (Gmail) signal quota problems with 403.
  if (response.status === 403) {
    const text = await response
      .clone()
      .text()
      .catch(() => '');
    if (/rate ?limit|quota|userRateLimitExceeded|ApplicationThrottled/i.test(text)) {
      throw new RateLimitError(
        `${req.context}: rate limited by provider`,
        parseRetryAfter(response.headers.get('retry-after')) ?? 60_000,
      );
    }
  }
  throw await toProviderError(response, req.context);
}

export async function readJson<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}
