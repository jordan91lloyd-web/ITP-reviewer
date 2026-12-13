import { describe, it, expect } from "vitest";
import { selectPhotos, spreadOrder, isPriorityItem, type PhotoCandidate } from "./photo-selection";

const photos = (itemKey: string, position: number, itemText: string, n: number): PhotoCandidate<string>[] =>
  Array.from({ length: n }, (_, i) => ({ itemKey, position, itemText, ref: `${itemKey}#${i}` }));

describe("spreadOrder", () => {
  it("covers first, last and middle before filling in", () => {
    expect(spreadOrder(9).slice(0, 3)).toEqual([0, 8, 4]);
  });
  it("returns every index exactly once", () => {
    for (const n of [0, 1, 2, 3, 7, 50]) {
      expect([...spreadOrder(n)].sort((a, b) => a - b)).toEqual(Array.from({ length: n }, (_, i) => i));
    }
  });
});

describe("isPriorityItem", () => {
  it("spots sign-off and test items", () => {
    expect(isPriorityItem("Engineer inspection of reinforcement")).toBe(true);
    expect(isPriorityItem("Flood test 24 hrs")).toBe(true);
    expect(isPriorityItem("Pre-pour approval")).toBe(true);
    expect(isPriorityItem("Formwork clean")).toBe(false);
  });
});

describe("selectPhotos", () => {
  it("takes sign-off items first, then spreads across the ITP", () => {
    const c = [
      ...photos("a", 1, "Formwork set out", 50), // one item with loads of photos
      ...Array.from({ length: 20 }, (_, i) => photos(`g${i}`, 10 + i, "General item", 3)).flat(),
      ...photos("eng", 40, "Engineer inspection certificate", 3),
    ];
    const picked = selectPhotos(c, 10);
    expect(picked).toHaveLength(10);
    expect(picked[0].itemKey).toBe("eng");
    // never more than 2 from one item, and the late item g19 is reached
    const counts = new Map<string, number>();
    for (const p of picked) counts.set(p.itemKey, (counts.get(p.itemKey) ?? 0) + 1);
    expect(Math.max(...counts.values())).toBeLessThanOrEqual(2);
    expect(picked.some((p) => p.itemKey === "g19")).toBe(true);
  });

  it("alternates between items and uses spare slots when few items have photos", () => {
    const picked = selectPhotos([...photos("x", 1, "A", 5), ...photos("y", 2, "B", 2)], 6);
    expect(picked.map((p) => p.ref)).toEqual(["x#0", "y#0", "x#1", "y#1", "x#2", "x#3"]);
  });
});
