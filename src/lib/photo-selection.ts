// ─── Photo selection for Procore imports ────────────────────────────────────
// Some ITPs carry hundreds of photos. Only a handful can go to Claude, so we
// choose WHICH ones before downloading anything:
//
//   1. Items that look like sign-offs / tests / hold points come first
//      (engineer inspection, certificate, NATA, flood test, pre-pour approval…).
//   2. The remaining items are taken in a "spread" order (first, last, middle,
//      quarters…) so photos come from across the whole ITP, not just the top.
//   3. Round-robin: one photo per item, then a second per item, and so on.
//
// Pure functions — no I/O — so the selection is easy to test.

export interface PhotoCandidate<T> {
  /** Groups photos by inspection item ("inspection" for top-level attachments). */
  itemKey: string;
  /** Item position in the ITP (for ordering); null if unknown. */
  position: number | null;
  /** Item wording (name + description), used to spot sign-off items. */
  itemText: string;
  ref: T;
}

const PRIORITY_PATTERN =
  /engineer|certif|sign[\s-]?off|signed|hold\s*point|witness|approv|inspection report|nata|test|flood|ponding|dft|thickness|pre[\s-]?pour|pre[\s-]?sheet|survey|compliance|docket|commission/i;

export function isPriorityItem(itemText: string): boolean {
  return PRIORITY_PATTERN.test(itemText);
}

/** Indices 0..n-1 ordered so the first k cover the range evenly: first, last, middle, quarters… */
export function spreadOrder(n: number): number[] {
  if (n <= 0) return [];
  if (n === 1) return [0];
  const out: number[] = [0, n - 1];
  const seen = new Set(out);
  let intervals: Array<[number, number]> = [[0, n - 1]];
  while (intervals.length) {
    const next: Array<[number, number]> = [];
    for (const [a, b] of intervals) {
      if (b - a < 2) continue;
      const mid = Math.floor((a + b) / 2);
      if (!seen.has(mid)) { seen.add(mid); out.push(mid); }
      next.push([a, mid], [mid, b]);
    }
    intervals = next;
  }
  return out;
}

/**
 * Chooses up to `max` photos. Returns them in selection order (most important
 * first). Photos within an item keep their Procore order.
 */
export function selectPhotos<T>(candidates: PhotoCandidate<T>[], max: number): PhotoCandidate<T>[] {
  if (max <= 0 || candidates.length === 0) return [];

  // Group by item, keeping first-seen order.
  const groups = new Map<string, PhotoCandidate<T>[]>();
  for (const c of candidates) {
    const g = groups.get(c.itemKey);
    if (g) g.push(c);
    else groups.set(c.itemKey, [c]);
  }
  const items = [...groups.values()].sort((a, b) => (a[0].position ?? Infinity) - (b[0].position ?? Infinity));

  const priority = items.filter((g) => isPriorityItem(g[0].itemText));
  const rest = items.filter((g) => !isPriorityItem(g[0].itemText));
  const ordered = [...priority, ...spreadOrder(rest.length).map((i) => rest[i])];

  // Round-robin: one photo from every item, then a second from every item,
  // and so on. With many items that means 1–2 per item; with few items the
  // spare slots still get used.
  const picked: PhotoCandidate<T>[] = [];
  const deepest = Math.max(...ordered.map((g) => g.length));
  for (let round = 0; round < deepest && picked.length < max; round++) {
    for (const g of ordered) {
      if (picked.length >= max) break;
      if (g[round]) picked.push(g[round]);
    }
  }
  return picked;
}
