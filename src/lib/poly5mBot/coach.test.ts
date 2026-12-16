import { describe, expect, it } from "vitest";
import { blockingRule, cleanRules, coachFeatures, validateRules, type CoachTrade } from "./coach";

const f = (px: number, key = "c70-80|e10-20|early|flow+|area+|calm") => coachFeatures(key, "UP", px, Date.UTC(2026, 11, 16, 17, 0))!;
const trades = (n: number, px: number, pnl: number): CoachTrade[] => Array.from({ length: n }, () => ({ f: f(px), cost: 100, pnl }));

describe("Astra coach rules", () => {
  it("reads price band and New York hour from an entry", () => {
    expect(f(0.55).px).toBe("<=55");
    expect(f(0.56).px).toBe("56-70");
    expect(f(0.71).px).toBe(">70");
    expect(f(0.6).hour).toBe("12");
  });

  it("blocks only entries matching every condition of a rule", () => {
    const rules = cleanRules([{ why: "x", conditions: [{ field: "px", value: ">70" }, { field: "time", value: "early" }] }]);
    expect(blockingRule(rules, f(0.8))).not.toBeNull();
    expect(blockingRule(rules, f(0.6))).toBeNull();
    expect(blockingRule(rules, f(0.8, "c70-80|e10-20|mid|flow+|area+|calm"))).toBeNull();
  });

  it("drops rules with unknown fields, unknown values or no conditions", () => {
    expect(cleanRules([{ why: "", conditions: [{ field: "moon", value: "full" }] }, { why: "", conditions: [{ field: "px", value: "cheap" }] }, { why: "", conditions: [] }])).toEqual([]);
  });

  it("keeps a rule only when the skipped trades did worse than average on unseen trades", () => {
    const unseen = [...trades(60, 0.5, 50), ...trades(40, 0.8, 5)];
    const good = cleanRules([{ why: "", conditions: [{ field: "px", value: ">70" }] }]);
    const bad = cleanRules([{ why: "", conditions: [{ field: "px", value: "<=55" }] }]);
    expect(validateRules(good, unseen).kept).toHaveLength(1);
    expect(validateRules(good, unseen).withRules.pnlPerDollar).toBe(0.5);
    expect(validateRules(bad, unseen).kept).toHaveLength(0);
  });

  it("rejects a rule backed by too few unseen trades, or one that would switch off most entries", () => {
    const thin = [...trades(100, 0.5, 50), ...trades(29, 0.8, -100)];
    expect(validateRules(cleanRules([{ why: "", conditions: [{ field: "px", value: ">70" }] }]), thin).kept).toHaveLength(0);
    const most = [...trades(20, 0.5, 50), ...trades(80, 0.8, 5)];
    expect(validateRules(cleanRules([{ why: "", conditions: [{ field: "px", value: ">70" }] }]), most).kept).toHaveLength(0);
  });
});
