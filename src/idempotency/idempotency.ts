import { UnprocessableEntityException } from '@nestjs/common';
import { createHash } from 'crypto';
import { EntityManager } from 'typeorm';
import { IdempotencyKey } from './idempotency-key.entity';

interface IdempotencyOptions {
  userId: string;
  key: string;
  /**
   * Name of the operation, e.g. 'transfer'. It is part of the hash, so a key
   * used for one operation can't be replayed for another.
   */
  operation: string;
  /** The inputs that define the request, already normalized. */
  request: unknown;
}

/**
 * Runs `work` at most once per (userId, key) and replays its saved result
 * for repeated requests.
 *
 * Call it inside a database transaction, with that transaction's manager, so
 * the key, the work and the saved response commit or roll back together. If
 * `work` throws, the key is rolled back too, so the request can be retried
 * with the same key.
 */
export async function withIdempotency<T>(
  manager: EntityManager,
  { userId, key, operation, request }: IdempotencyOptions,
  work: () => Promise<T>,
): Promise<T> {
  const requestHash = createHash('sha256')
    .update(JSON.stringify({ operation, request }))
    .digest('hex');

  // 1. Claim the key. If another transaction is using the same key, this
  //    waits until it commits (conflict: no row returned) or rolls back
  //    (our insert succeeds and we do the work ourselves).
  const claimed: unknown[] = await manager.query(
    `INSERT INTO idempotency_keys (user_id, key, request_hash)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id, key) DO NOTHING
     RETURNING key`,
    [userId, key, requestHash],
  );

  // 2. Key already used: replay the saved response.
  if (claimed.length === 0) {
    const existing = await manager.findOneByOrFail(IdempotencyKey, {
      userId,
      key,
    });

    if (existing.requestHash !== requestHash) {
      throw new UnprocessableEntityException(
        'Idempotency-Key was already used with a different request',
      );
    }

    // Stored as JSON, so values like dates come back as strings, which is
    // exactly what the original HTTP response contained.
    return existing.response as T;
  }

  // 3. New key: do the work, then save its result in the same transaction.
  const result = await work();

  // `as object`: TypeORM's types can't tell that a generic T fits a jsonb column
  await manager.update(
    IdempotencyKey,
    { userId, key },
    { response: result as object },
  );

  return result;
}
