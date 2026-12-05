/**
 * Utilitaires de limitation de débit (fenêtre glissante) et de backoff exponentiel
 * pour protéger Socket.IO, les routes REST et les quotas de l'API Google Drive.
 */

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

export interface SlidingWindowOptions {
  maxRequests: number;
  windowMs: number;
  maxKeys?: number;
}

export class SlidingWindowRateLimiter {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private readonly buckets = new Map<string, number[]>();

  constructor(options: SlidingWindowOptions) {
    this.maxRequests = Math.max(1, Math.floor(options.maxRequests));
    this.windowMs = Math.max(100, Math.floor(options.windowMs));
    this.maxKeys = Math.max(100, Math.floor(options.maxKeys ?? 10_000));
  }

  consume(key: string, nowMs = Date.now()): RateLimitDecision {
    const cutoff = nowMs - this.windowMs;
    const existing = this.buckets.get(key);
    const active = existing ? existing.filter((ts) => ts > cutoff) : [];

    if (active.length >= this.maxRequests) {
      const oldest = active[0] ?? nowMs;
      const retryAfterMs = Math.max(1, oldest + this.windowMs - nowMs);
      this.buckets.set(key, active);
      return {
        allowed: false,
        remaining: 0,
        retryAfterMs,
      };
    }

    active.push(nowMs);
    this.buckets.set(key, active);

    if (this.buckets.size > this.maxKeys) {
      this.prune(nowMs);
    }

    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - active.length),
      retryAfterMs: 0,
    };
  }

  inspect(key: string, nowMs = Date.now()): {
    used: number;
    limit: number;
    remaining: number;
    retryAfterMs: number;
  } {
    const cutoff = nowMs - this.windowMs;
    const existing = this.buckets.get(key);
    const active = existing ? existing.filter((ts) => ts > cutoff) : [];
    const used = active.length;
    const remaining = Math.max(0, this.maxRequests - used);
    const retryAfterMs =
      remaining === 0 && active[0] !== undefined
        ? Math.max(1, active[0] + this.windowMs - nowMs)
        : 0;
    return {
      used,
      limit: this.maxRequests,
      remaining,
      retryAfterMs,
    };
  }

  deleteKey(key: string): void {
    this.buckets.delete(key);
  }

  clear(): void {
    this.buckets.clear();
  }

  private prune(nowMs: number): void {
    const cutoff = nowMs - this.windowMs;
    for (const [k, timestamps] of this.buckets.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.buckets.delete(k);
      } else {
        this.buckets.set(k, active);
      }
    }
  }
}

export interface BackoffOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  jitterRatio?: number;
  sleep?: (ms: number) => Promise<void>;
  onRetry?: (attempt: number, delayMs: number, error: unknown) => void;
}

export function getHttpStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const err = error as {
    code?: number | string;
    status?: number;
    response?: { status?: number };
  };
  if (typeof err.response?.status === 'number') return err.response.status;
  if (typeof err.status === 'number') return err.status;
  if (typeof err.code === 'number') return err.code;
  return undefined;
}

function getDriveErrorReasons(error: unknown): string[] {
  if (!error || typeof error !== 'object') return [];
  const err = error as {
    errors?: Array<{ reason?: string }>;
    response?: { data?: { error?: { errors?: Array<{ reason?: string }> } } };
  };
  const reasons: string[] = [];
  for (const item of err.errors ?? []) {
    if (typeof item?.reason === 'string') reasons.push(item.reason);
  }
  for (const item of err.response?.data?.error?.errors ?? []) {
    if (typeof item?.reason === 'string') reasons.push(item.reason);
  }
  return reasons;
}

function getRetryAfterMs(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const headers = (error as { response?: { headers?: Record<string, unknown> } }).response?.headers;
  if (!headers || typeof headers !== 'object') return null;
  const raw = headers['retry-after'] ?? headers['Retry-After'];
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.round(raw * 1000);
  }
  if (typeof raw === 'string') {
    const seconds = Number(raw.trim());
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.round(seconds * 1000);
    }
  }
  return null;
}

/**
 * Détermine si une erreur Google Drive API relève d'une surcharge temporaire (429 / 503 / quota)
 * justifiant un réessai avec backoff exponentiel.
 */
export function isRetryableDriveError(error: unknown): boolean {
  const status = getHttpStatus(error);
  if (status === 429 || status === 503 || status === 500 || status === 502 || status === 504) {
    return true;
  }

  const reasons = getDriveErrorReasons(error);
  if (
    reasons.some((r) =>
      [
        'rateLimitExceeded',
        'userRateLimitExceeded',
        'sharingRateLimitExceeded',
        'backendError',
        'internalError',
      ].includes(r)
    )
  ) {
    return true;
  }

  if (error && typeof error === 'object') {
    const code = (error as { code?: unknown }).code;
    if (code === 'ECONNRESET' || code === 'ETIMEDOUT' || code === 'EAI_AGAIN') {
      return true;
    }
  }

  return false;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Exécute un appel vers l'API Google Drive avec backoff exponentiel et gigue sur 429/503.
 */
export async function executeWithBackoff<T>(
  operation: () => Promise<T>,
  options?: BackoffOptions
): Promise<T> {
  const maxRetries = Math.max(0, options?.maxRetries ?? 4);
  const baseDelayMs = Math.max(1, options?.baseDelayMs ?? 300);
  const maxDelayMs = Math.max(baseDelayMs, options?.maxDelayMs ?? 8_000);
  const jitterRatio = Math.min(1, Math.max(0, options?.jitterRatio ?? 0.25));
  const sleep = options?.sleep ?? defaultSleep;

  let attempt = 0;
  while (true) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= maxRetries || !isRetryableDriveError(error)) {
        throw error;
      }

      const retryAfterMs = getRetryAfterMs(error);
      const exponentialMs = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt));
      const jitterMs = Math.round(exponentialMs * jitterRatio * Math.random());
      const delayMs = retryAfterMs !== null ? Math.min(maxDelayMs, retryAfterMs) : exponentialMs + jitterMs;

      attempt += 1;
      options?.onRetry?.(attempt, delayMs, error);
      await sleep(delayMs);
    }
  }
}
