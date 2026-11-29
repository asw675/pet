import { characterPackLimits, idSchema } from '@pet-desktop/contracts';
import { z } from 'zod';

export const modelOutfitByteLimit = characterPackLimits.glbBytes;
export const modelOutfitRequestSchema = z.strictObject({ characterId: idSchema, outfitId: idSchema });
export type ModelOutfitRequest = z.infer<typeof modelOutfitRequestSchema>;
export const modelLibraryStateSchema = z.strictObject({
  revision: z.number().int().nonnegative(),
  missing: z.array(modelOutfitRequestSchema).max(4096),
});
export type ModelLibraryState = z.infer<typeof modelLibraryStateSchema>;

export const modelLibraryDeleteResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), state: modelLibraryStateSchema }),
  z.strictObject({ ok: z.literal(false), code: z.enum([
    'INVALID_REQUEST', 'FORBIDDEN', 'NOT_FOUND', 'CANCELLED', 'BUSY', 'STORAGE_ERROR',
  ]) }),
]);
export type ModelLibraryDeleteResult = z.infer<typeof modelLibraryDeleteResultSchema>;

const modelBytes = z.custom<ArrayBuffer>((value) => Object.prototype.toString.call(value) === '[object ArrayBuffer]'
  && (value as ArrayBuffer).byteLength > 0 && (value as ArrayBuffer).byteLength <= modelOutfitByteLimit);

export const modelOutfitReadResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), data: modelBytes }),
  z.strictObject({ ok: z.literal(false), code: z.enum(['INVALID_REQUEST', 'FORBIDDEN', 'NOT_FOUND', 'LOAD_FAILED']) }),
]);
export type ModelOutfitReadResult = z.infer<typeof modelOutfitReadResultSchema>;
