// ─── Budget rows from Procore's v2.0 budget endpoints ────────────────────────
// Procore removes the v1.0 budget row endpoints on 30 Sep 2027:
//   /rest/v1.0/budget_views/{id}/detail_rows
//   /rest/v1.0/budget_view_snapshots/{id}/detail_rows
//   /rest/v1.0/budget_views/{id}/summary_rows
// Their replacement is one v2.0 endpoint per kind, with a snapshot named by
// `source_snapshot_id`. The v2.0 response is a different shape, so this file
// turns it back into the v1.0 row shape the rest of the cost tools read
// (`toBudgetLines` in financials.ts). Nothing downstream changes.
//
// What differs in v2.0 (checked on live jobs, Jan 2027):
//   • A column's value sits at `column_<id>.reference`; its name comes from the
//     v2.0 Budget View's `columns` (`attribute` → `label`).
//   • The label is the VIEW's label. Where the same underlying column is used
//     twice in a company's views Procore adds a number ("Pending VARs 2").
//     v1.0 gave the plain name, so a trailing " 2" to " 9" is dropped unless
//     that would make two columns share a name.
//     For the live budget the names are taken from the view's own column list
//     (/rest/v1.0/budget_views/{id}/budget_detail_columns, not deprecated),
//     which gives exactly the v1.0 names; the v2.0 labels are the fallback.
//     A snapshot's v2.0 labels matched v1.0 on every snapshot compared.
//   • `wbs_code` has the code and description but only ids for its segments;
//     the cost code's id is the item of the segment whose type is "cost_code".
//   • Pages of at most 100 rows, and paging works (v1.0 ignored `page`).
//   • Unbudgeted rows are always included (v1.0 needed budget_row_type=all).
//   • On a snapshot, the reason on the row with no cost code reads "Cost Code
//     and Cost Type are missing." where v1.0 wrote it in lower case. Wording only.
//
// Proof (2 Jan 2027): both readers run side by side on six jobs, the live
// budget and up to six snapshots each (41 sets, 3,777 rows). Every row, code,
// description, id, column and forecast agreed to the cent, as did Procore's
// own totals row; the wording above was the only difference.

/** One column of a v2.0 Budget View. */
export interface V2Column {
  id?: string | number;
  attribute?: string;
  label?: string;
  /** True when the label is already the name to show (no view number to drop). */
  exact?: boolean;
}

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const ref = (v: unknown): unknown => (isObj(v) ? v.reference : v);

/**
 * The name each `column_<id>` attribute is shown under. Pure.
 * Labels are kept as Procore gives them, except a trailing view number
 * (" 2" to " 9") which is dropped when the shorter name is not already taken.
 */
export function columnNames(columns: V2Column[]): Map<string, string> {
  const own = columns.filter((c) => typeof c.attribute === "string" && c.attribute.startsWith("column_") && typeof c.label === "string" && c.label.trim());
  const labels = own.map((c) => c.label!.trim());
  const lower = (s: string) => s.toLowerCase();
  const out = new Map<string, string>();
  const used = new Set<string>();
  own.forEach((c, i) => {
    const label = labels[i];
    const short = c.exact ? label : label.replace(/ [2-9]$/, "");
    const clashes = short !== label && labels.some((l, j) => j !== i && (lower(l) === lower(short) || lower(l.replace(/ [2-9]$/, "")) === lower(short)));
    let name = clashes ? label : short;
    // Two columns must never share a name: the second would overwrite the first.
    if (used.has(lower(name))) name = label;
    if (used.has(lower(name))) name = `${label} (${String(c.attribute).replace("column_", "")})`;
    used.add(lower(name));
    out.set(c.attribute!, name);
  });
  return out;
}

/**
 * The v2.0 columns with each label replaced by the name the view's own column
 * list gives for the same column id, where it has one. Pure.
 */
export function withViewNames(columns: V2Column[], viewColumns: unknown): V2Column[] {
  if (!Array.isArray(viewColumns)) return columns;
  const byId = new Map<string, string>();
  for (const c of viewColumns.filter(isObj)) {
    if (c.id !== undefined && c.id !== null && typeof c.name === "string" && c.name.trim()) byId.set(String(c.id), c.name.trim());
  }
  return columns.map((c) => {
    const id = typeof c.attribute === "string" && c.attribute.startsWith("column_") ? c.attribute.slice("column_".length) : null;
    const name = id ? byId.get(id) : undefined;
    return name ? { ...c, label: name, exact: true } : c;
  });
}

/** One v2.0 detail row as a v1.0 detail row. Pure. */
export function toV1Row(row: Json, names: Map<string, string>, costCodeSegmentId: string | null): Json {
  const wbs = isObj(row.wbs_code) ? row.wbs_code : {};
  const item = isObj(row.budget_line_item) ? row.budget_line_item : {};
  const forecast = isObj(row.budget_forecast) ? row.budget_forecast : null;
  const segments = Array.isArray(wbs.segment_items) ? (wbs.segment_items as Json[]) : [];
  const costCode = costCodeSegmentId ? segments.find((s) => String(s.segment_id) === costCodeSegmentId) : undefined;
  const lineItemId = item.id === null || item.id === undefined || item.id === "" ? null : Number(item.id);

  const out: Json = {
    id: lineItemId,
    budget_row_id: wbs.id === undefined || wbs.id === null ? undefined : String(wbs.id),
    wbs_code_id: wbs.id === undefined || wbs.id === null ? undefined : Number(wbs.id),
    wbs_code: { id: wbs.id, flat_code: wbs.flat_code ?? "", description: wbs.description ?? "", flat_name: wbs.flat_name ?? "" },
    cost_code_id: costCode ? Number(costCode.segment_item_id) || 0 : 0,
    budgeted: lineItemId !== null,
    budgetable: item.budgetable ?? null,
    unbudgeted_reason: item.unbudgeted_reason ?? null,
    calculation_strategy: item.calculation_strategy ?? null,
    quantity: item.quantity ?? null,
    unit_cost: item.unit_cost ?? null,
    uom: item.uom ?? null,
    budget_forecast: forecast
      ? { id: forecast.id ?? null, amount: forecast.amount, automatic_amount: forecast.automatic_amount, automatically_calculated: forecast.automatically_calculated, calculation_strategy: forecast.calculation_strategy, notes: forecast.notes }
      : undefined,
  };
  const original = ref(row.original_budget_amount) ?? item.original_budget_amount;
  if (original !== undefined && original !== null) out.original_budget_amount = original;
  for (const [attribute, name] of names) {
    const value = ref(row[attribute]);
    if (value !== undefined && value !== null) out[name] = value;
  }
  return out;
}

/** Every v2.0 detail row as a v1.0 row. Pure. */
export function toV1Rows(rows: unknown[], columns: V2Column[], costCodeSegmentId: string | null): Json[] {
  const names = columnNames(columns);
  return rows.filter(isObj).map((r) => toV1Row(r, names, costCodeSegmentId));
}

/**
 * v2.0 summary rows (one per group) as the single totals row the tie-out
 * reads: each named column, `original_budget_amount` and `budget_forecast.amount`,
 * added across the groups. Null when there are no rows. Pure.
 */
export function toV1Summary(rows: unknown[], columns: V2Column[]): Json | null {
  const list = rows.filter(isObj);
  if (!list.length) return null;
  const names = columnNames(columns);
  const n = (v: unknown) => {
    const x = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
    return Number.isFinite(x) ? x : null;
  };
  const round2 = (x: number) => Math.round(x * 100) / 100;
  const sums = new Map<string, number>();
  const add = (key: string, v: unknown) => {
    const x = n(v);
    if (x !== null) sums.set(key, round2((sums.get(key) ?? 0) + x));
  };
  for (const r of list) {
    for (const [attribute, name] of names) add(name, ref(r[attribute]));
    add("original_budget_amount", ref(r.original_budget_amount));
    add("\u0000ftc", ref(r.budget_forecast_amount) ?? r.budget_forecast);
  }
  const out: Json = {};
  for (const [k, v] of sums) if (k !== "\u0000ftc") out[k] = v;
  if (sums.has("\u0000ftc")) out.budget_forecast = { amount: sums.get("\u0000ftc") };
  return out;
}

/** The id of the segment that holds cost codes, from the project's WBS segments. Pure. */
export function costCodeSegment(segments: unknown): string | null {
  if (!Array.isArray(segments)) return null;
  const hit = segments.filter(isObj).find((s) => s.type === "cost_code");
  return hit && hit.id !== undefined && hit.id !== null ? String(hit.id) : null;
}
