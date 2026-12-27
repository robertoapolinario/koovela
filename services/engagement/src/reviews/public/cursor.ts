import { z } from 'zod';

/** Posição na lista de avaliações: a última que a página anterior mostrou. */
export interface Position {
  readonly publishAt: Date;
  readonly reviewId: string;
}

const positionSchema = z.tuple([z.number().int().positive().max(8.64e15), z.uuid()]);

export const encodeCursor = (p: Position): string => Buffer.from(JSON.stringify([p.publishAt.getTime(), p.reviewId])).toString('base64url');

/** `null` se o cursor não saiu daqui. */
export function decodeCursor(cursor: string): Position | null {
  try {
    const [at, reviewId] = positionSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
    return { publishAt: new Date(at), reviewId };
  } catch {
    return null;
  }
}
