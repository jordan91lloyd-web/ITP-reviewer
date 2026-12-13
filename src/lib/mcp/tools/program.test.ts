import { describe, expect, it } from "vitest";
import { addDays, pickProgram, type ProgramInputs } from "./program";

const base: ProgramInputs = {
  today: "2026-12-13",
  projectCompletion: null,
  projectProjectedFinish: null,
  contractCompletion: null,
  contractSubstantialCompletion: null,
  contractActualCompletion: null,
  variationRevisedPc: null,
  approvedEotDays: 0,
  scheduleFinish: null,
  notesDate: null,
};

describe("pickProgram", () => {
  it("uses the project completion date when the contract has none, and adds approved variation days", () => {
    const p = pickProgram({ ...base, projectCompletion: "2025-12-18", approvedEotDays: 5, projectProjectedFinish: "2026-09-17" });
    expect(p.contract_pc?.date).toBe("2025-12-18");
    expect(p.revised_contract_pc?.date).toBe("2025-12-23");
    expect(p.forecast_pc?.source).toMatch(/projected finish/);
    expect(p.delay_days).toBe(268);
  });

  it("prefers an imported program, then forecast notes, and lists dates that disagree", () => {
    const p = pickProgram({
      ...base,
      contractSubstantialCompletion: "2027-03-01",
      projectCompletion: "2026-01-01",
      scheduleFinish: { date: "2027-05-01", source: "schedule" },
      notesDate: { date: "2027-04-29", mentions: 6 },
      projectProjectedFinish: "2026-09-17",
    });
    expect(p.contract_pc?.source).toMatch(/substantial/);
    expect(p.forecast_pc?.date).toBe("2027-05-01");
    expect(p.disagreements.map((d) => d.date)).toEqual(["2026-09-17"]); // notes within a week, not listed
    expect(p.delay_days).toBe(61);
  });

  it("uses a revised PC on a variation over day counts, and actual completion over any forecast", () => {
    const p = pickProgram({ ...base, contractCompletion: "2026-06-30", variationRevisedPc: "2026-08-31", approvedEotDays: 10, contractActualCompletion: "2026-09-10", notesDate: { date: "2027-01-01", mentions: 1 } });
    expect(p.revised_contract_pc?.date).toBe("2026-08-31");
    expect(p.forecast_pc?.date).toBe("2026-09-10");
    expect(p.delay_days).toBe(10);
  });

  it("gives no delay when there is no contract date", () => {
    const p = pickProgram({ ...base, notesDate: { date: "2027-04-29", mentions: 2 } });
    expect(p.contract_pc).toBeNull();
    expect(p.delay_days).toBeNull();
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
  });
});
