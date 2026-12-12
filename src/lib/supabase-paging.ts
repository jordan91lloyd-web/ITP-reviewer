// ─── Supabase paging helper ──────────────────────────────────────────────────
// Supabase (PostgREST) returns at most 1000 rows per request by default, with
// no error — so company-wide queries silently undercount once a table grows.
// fetchAllRows() pages through with .range() until a short page comes back,
// and surfaces errors instead of returning partial data.

const PAGE_SIZE = 1000;
const MAX_ROWS = 100_000;

type RangeQuery<T> = {
  range(from: number, to: number): PromiseLike<{ data: T[] | null; error: { message: string } | null }>;
};

/**
 * @param makeQuery builds a FRESH filtered/ordered query each call, e.g.
 *   () => supabase.from("review_records").select("...").eq("company_id", id).order("id")
 *   Include a stable .order() so pages don't overlap or skip rows.
 */
export async function fetchAllRows<T>(makeQuery: () => RangeQuery<T>): Promise<T[]> {
  const all: T[] = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE_SIZE) {
    const { data, error } = await makeQuery().range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const rows = data ?? [];
    all.push(...rows);
    if (rows.length < PAGE_SIZE) return all;
  }
  console.error(`[supabase-paging] hit MAX_ROWS (${MAX_ROWS}) — results truncated`);
  return all;
}
