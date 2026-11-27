import { z } from 'zod';

export const hostScalePercents = Object.freeze([50, 75, 100, 125, 150, 200, 250, 300, 350, 400] as const);
export const hostScaleSchema = z.literal(hostScalePercents);
export type HostScale = z.infer<typeof hostScaleSchema>;
