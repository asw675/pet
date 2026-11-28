import { characterPackLimits, idSchema } from '@pet-desktop/contracts';
import { z } from 'zod';

export const modelOutfitByteLimit = characterPackLimits.glbBytes;
export const modelOutfitRequestSchema = z.strictObject({ characterId: idSchema, outfitId: idSchema });
export type ModelOutfitRequest = z.infer<typeof modelOutfitRequestSchema>;

const modelBytes = z.custom<ArrayBuffer>((value) => Object.prototype.toString.call(value) === '[object ArrayBuffer]'
  && (value as ArrayBuffer).byteLength > 0 && (value as ArrayBuffer).byteLength <= modelOutfitByteLimit);

export const modelOutfitReadResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), data: modelBytes }),
  z.strictObject({ ok: z.literal(false), code: z.enum(['INVALID_REQUEST', 'FORBIDDEN', 'NOT_FOUND', 'LOAD_FAILED']) }),
]);
export type ModelOutfitReadResult = z.infer<typeof modelOutfitReadResultSchema>;
