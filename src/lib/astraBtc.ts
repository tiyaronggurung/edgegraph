import { z } from "zod";

export const ASTRA_MODEL = "gpt-6.3-astra";
export const astraSnapshotSchema = z.object({
  windowSec: z.union([z.literal(300), z.literal(900)]),
  windowStart: z.number().int().positive(),
  capturedAt: z.number().int().positive(),
  spot: z.number().finite().positive(),
  strike: z.number().finite().positive(),
  ourUp: z.number().min(0).max(1).nullable(),
  marketUp: z.number().min(0).max(1).nullable(),
  volumeIn: z.number().finite().nonnegative().nullable(),
  volumeOut: z.number().finite().nonnegative().nullable(),
  flowImbalance: z.number().min(-1).max(1).nullable(),
  rsi: z.number().min(0).max(100).nullable(),
});
export type AstraSnapshot = z.infer<typeof astraSnapshotSchema>;
export const astraVerdictSchema = z.object({
  bias: z.enum(["UP", "DOWN", "WAIT"]),
  reason: z.string().min(1).max(700),
  risk: z.string().min(1).max(500),
});
export type AstraVerdict = z.infer<typeof astraVerdictSchema>;
export type AstraResult = { ok: true; verdict: AstraVerdict; snapshot: AstraSnapshot; analyzedAt: number; model: string } | { ok: false; error: string };
export function snapshotIsCurrent(s: AstraSnapshot, now: number) {
  const duration = s.windowSec * 1000;
  return s.windowStart === Math.floor(now / duration) * duration &&
    s.capturedAt >= s.windowStart && s.capturedAt <= now + 2000 && now - s.capturedAt <= 30_000;
}
export function verdictIsCurrent(s: AstraSnapshot, now: number) {
  return s.windowStart === Math.floor(now / (s.windowSec * 1000)) * s.windowSec * 1000 && now - s.capturedAt <= 60_000;
}
