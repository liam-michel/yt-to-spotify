import type { Logger } from 'pino';
import { z } from 'zod';

export class RateLimitError extends Error {
  retryAfterMs: number;

  constructor(retryAfterMs: number) {
    super('Rate limited');
    this.name = 'RateLimitError';
    this.retryAfterMs = retryAfterMs;
  }
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  logger: Logger,
  maxRetries = 3,
): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof RateLimitError && attempt < maxRetries) {
        attempt++;
        logger.warn(
          { retryAfterMs: error.retryAfterMs, attempt },
          'Rate limited, retrying...',
        );
        await new Promise((r) => setTimeout(r, error.retryAfterMs));
      } else {
        throw error;
      }
    }
  }
}

export async function handleResponse<TSchema extends z.ZodSchema>(
  response: Response,
  schema: TSchema,
  logger: Logger,
  responseErrorMessage: string,
): Promise<z.infer<TSchema>> {
  if (response.status === 429) {
    const retryAfter = response.headers.get('Retry-After');
    const retryAfterMs = retryAfter ? parseInt(retryAfter) * 1000 : 2000;
    logger.warn({ retryAfterMs }, 'Rate limited by Spotify');
    throw new RateLimitError(retryAfterMs);
  }
  if (!response.ok) {
    const body = await response.text();
    logger.error({ status: response.status, body }, responseErrorMessage);
    throw new Error(`${responseErrorMessage} (${response.status}): ${body}`);
  }

  const data = await response.json();
  const parsed = await schema.safeParseAsync(data);
  if (!parsed.success) {
    logger.error({ data, error: parsed.error }, 'Invalid response');
    throw new Error('Invalid response');
  }

  return parsed.data;
}
