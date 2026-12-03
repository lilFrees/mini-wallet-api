import { BadRequestException } from '@nestjs/common';
import { isUUID } from 'class-validator';

export interface Cursor {
  id: string;
  createdAt: Date;
}

export function encodeCursor({ id, createdAt }: Cursor) {
  const json = JSON.stringify({ id, createdAt: createdAt.toISOString() });
  return Buffer.from(json).toString('base64url');
}

export function decodeCursor(rawCursor: string) {
  try {
    const parsed = JSON.parse(
      Buffer.from(rawCursor, 'base64url').toString(),
    ) as {
      createdAt?: unknown;
      id?: unknown;
    };

    if (typeof parsed.createdAt === 'string' && typeof parsed.id === 'string') {
      const createdAt = new Date(parsed.createdAt);
      if (!isNaN(createdAt.getTime()) && isUUID(parsed.id)) {
        return { createdAt, id: parsed.id };
      }
    }
  } catch {
    //
  }
  throw new BadRequestException('Invalid cursor');
}
