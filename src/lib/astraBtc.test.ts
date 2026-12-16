import { describe, expect, it } from "vitest";
import { ASTRA_MODEL, astraSnapshotSchema, astraVerdictSchema, snapshotIsCurrent, verdictIsCurrent, type AstraSnapshot } from "./astraBtc";
const now = 1_800_000_010_000;
const sample = (windowSec: 300 | 900): AstraSnapshot => ({ windowSec, windowStart: Math.floor(now / (windowSec * 1000)) * windowSec * 1000, capturedAt: now, spot: 80010, strike: 80000, ourUp: 0.65, marketUp: 0.6, volumeIn: 10, volumeOut: 8, flowImbalance: 0.1, rsi: 55 });
describe("Astra advisory isolation", () => {
  it("uses the requested Astra 6.3 model", () => expect(ASTRA_MODEL).toBe("gpt-6.3-astra"));
  it.each([300, 900] as const)("rejects prior-window snapshots on the %ss clock", duration => {
    const s = sample(duration);
    expect(snapshotIsCurrent(s, now)).toBe(true);
    expect(snapshotIsCurrent({ ...s, windowStart: s.windowStart - duration * 1000 }, now)).toBe(false);
  });
  it("expires old snapshots and verdicts", () => {
    const s = sample(900);
    expect(snapshotIsCurrent({ ...s, capturedAt: now - 31_000 }, now)).toBe(false);
    expect(verdictIsCurrent({ ...s, capturedAt: now - 61_000 }, now)).toBe(false);
  });
  it("allows abstention and rejects invented directions or invalid market data", () => {
    expect(astraVerdictSchema.parse({ bias: "WAIT", reason: "Mixed flow", risk: "Reversal" }).bias).toBe("WAIT");
    expect(astraVerdictSchema.safeParse({ bias: "BUY", reason: "x", risk: "x" }).success).toBe(false);
    expect(astraSnapshotSchema.safeParse({ ...sample(300), spot: -1 }).success).toBe(false);
  });
});
