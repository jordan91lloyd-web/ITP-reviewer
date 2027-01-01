"use client";

// ─── Cost Reports tab: shared formatting and small building blocks ───────────

import type { CSSProperties, ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

// ── Formatting ───────────────────────────────────────────────────────────────

/** Dollars and cents, negatives in brackets (accounting style). Null = not known. */
export function money(v: number | null | undefined, cents = true): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "Not known";
  const abs = Math.abs(v).toLocaleString("en-AU", { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 });
  // -0.00 is nil, not a negative.
  return v < 0 && Math.abs(v) >= (cents ? 0.005 : 0.5) ? `($${abs})` : `$${abs}`;
}

/** A change: always signed, so a rise and a fall cannot be confused. */
export function signedMoney(v: number | null | undefined, cents = true): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "Not known";
  if (Math.abs(v) < (cents ? 0.005 : 0.5)) return cents ? "$0.00" : "$0";
  const abs = Math.abs(v).toLocaleString("en-AU", { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 });
  return `${v > 0 ? "+" : "−"}$${abs}`;
}

export function pct(v: number | null | undefined): string {
  return v === null || v === undefined || !Number.isFinite(v) ? "Not known" : `${v.toFixed(2)}%`;
}

export function signedPct(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "Not known";
  if (Math.abs(v) < 0.005) return "0.00 pts";
  return `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(2)} pts`;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export function monthLabel(month: string, short = false): string {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) return month;
  const name = MONTHS[Number(m[2]) - 1] ?? month;
  return short ? `${name.slice(0, 3)} ${m[1].slice(2)}` : `${name} ${m[1]}`;
}

export function dayLabel(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1].slice(0, 3)} ${m[1]}` : "-";
}

/** Date and time in Sydney, for "captured at". */
export function dateTimeLabel(iso: string | null | undefined): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}

/** Colour for a figure where a positive number is good (profit, cash) or bad (cost growth). */
export function toneColor(v: number | null | undefined, positiveIs: "good" | "bad" | "neutral" = "good"): string {
  if (v === null || v === undefined || positiveIs === "neutral" || Math.abs(v) < 0.005) return "var(--hp-text-primary)";
  const good = positiveIs === "good" ? v > 0 : v < 0;
  return good ? "var(--hp-sage-500)" : "var(--hp-critical)";
}

// ── Building blocks ──────────────────────────────────────────────────────────

export const cardStyle: CSSProperties = { border: "1px solid var(--hp-border)", borderRadius: 0, backgroundColor: "var(--hp-surface)" };
export const thStyle: CSSProperties = { padding: "6px 10px", fontWeight: 500, fontSize: 11, color: "var(--hp-text-muted)", textAlign: "left", whiteSpace: "nowrap", borderBottom: "1px solid var(--hp-border)", backgroundColor: "var(--hp-bg)" };
export const tdStyle: CSSProperties = { padding: "6px 10px", fontSize: 12, color: "var(--hp-text-primary)", verticalAlign: "top" };
export const numStyle: CSSProperties = { ...tdStyle, textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" };
export const buttonStyle: CSSProperties = { fontSize: 12, padding: "5px 14px", borderRadius: 999, border: "1px solid var(--hp-border)", backgroundColor: "var(--hp-surface)", color: "var(--hp-text-secondary)", cursor: "pointer" };
export const primaryButtonStyle: CSSProperties = { ...buttonStyle, border: "1px solid var(--hp-warm-800)", backgroundColor: "var(--hp-warm-800)", color: "#fff", fontWeight: 500 };

export function Pill({ children, tone = "neutral", title }: { children: ReactNode; tone?: "good" | "warn" | "bad" | "info" | "neutral"; title?: string }) {
  const colors: Record<string, [string, string]> = {
    good: ["var(--hp-compliant-bg)", "var(--hp-sage-500)"],
    warn: ["var(--hp-significant-bg)", "var(--hp-significant)"],
    bad: ["var(--hp-critical-bg)", "var(--hp-critical)"],
    info: ["var(--hp-minor-bg)", "var(--hp-minor)"],
    neutral: ["var(--hp-warm-100)", "var(--hp-text-secondary)"],
  };
  const [bg, fg] = colors[tone];
  return (
    <span title={title} style={{ display: "inline-block", fontSize: 11, fontWeight: 600, padding: "1px 8px", borderRadius: 999, backgroundColor: bg, color: fg, whiteSpace: "nowrap" }}>
      {children}
    </span>
  );
}

export function StatusPill({ status }: { status: string }) {
  return <Pill tone={status === "final" ? "good" : status === "superseded" ? "neutral" : "warn"}>{status === "final" ? "Final" : status === "superseded" ? "Superseded" : "Draft"}</Pill>;
}

/** A titled, collapsible block of the report page. */
/** A small heading over a run of sections, so a long page reads in parts. */
export function GroupHeading({ children }: { children: ReactNode }) {
  return <h2 style={{ fontSize: 11, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--hp-text-muted)", marginTop: 10, marginBottom: -6 }}>{children}</h2>;
}

/** Room for the page's jump bar when a section is scrolled to. */
export const JUMP_OFFSET = 52;

export function Section({ id, title, count, note, open, onToggle, children }: { id?: string; title: string; count?: number | string | null; note?: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <section id={id} style={{ ...cardStyle, scrollMarginTop: JUMP_OFFSET }}>
      <button type="button" onClick={onToggle} aria-expanded={open} className="w-full text-left flex items-center gap-2" style={{ padding: "10px 14px", background: "none", border: "none", cursor: "pointer" }}>
        {open ? <ChevronDown className="h-4 w-4 shrink-0" style={{ color: "var(--hp-text-muted)" }} /> : <ChevronRight className="h-4 w-4 shrink-0" style={{ color: "var(--hp-text-muted)" }} />}
        <span style={{ fontSize: 14, fontWeight: 600, color: "var(--hp-text-primary)" }}>{title}</span>
        {count !== undefined && count !== null && <span style={{ fontSize: 12, color: "var(--hp-text-muted)" }}>({count})</span>}
        {note && <span style={{ fontSize: 12, color: "var(--hp-text-muted)", marginLeft: "auto" }}>{note}</span>}
      </button>
      {open && <div style={{ padding: "0 14px 14px" }}>{children}</div>}
    </section>
  );
}

export function Note({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "warn" | "bad" }) {
  const color = tone === "warn" ? "var(--hp-significant)" : tone === "bad" ? "var(--hp-critical)" : "var(--hp-text-muted)";
  return <p style={{ fontSize: 12, color, lineHeight: 1.5, marginTop: 6 }}>{children}</p>;
}

/** "Showing 10 of 14": for a list the stored summary keeps only part of. Nothing when the whole list is shown. */
export function Shown({ rows, of, where = "Every record is under Registers in full, below." }: { rows: number; of: unknown; where?: string }) {
  if (typeof of !== "number" || !Number.isFinite(of) || of <= rows) return null;
  return (
    <Note tone="warn">
      Showing {rows} of {of}. {where}
    </Note>
  );
}

export function Loading({ what }: { what: string }) {
  return <div style={{ padding: 24, fontSize: 13, color: "var(--hp-text-muted)" }}>Loading {what}...</div>;
}

export function ErrorBox({ message, hint, onRetry }: { message: string; hint?: string | null; onRetry?: () => void }) {
  return (
    <div style={{ margin: 24, padding: "12px 16px", borderRadius: 8, backgroundColor: "var(--hp-critical-bg)", border: "1px solid var(--hp-critical-bg)" }}>
      <div style={{ fontSize: 13, color: "var(--hp-critical)", fontWeight: 500 }}>{message}</div>
      {hint && <div style={{ fontSize: 12, color: "var(--hp-text-secondary)", marginTop: 4 }}>{hint}</div>}
      {onRetry && (
        <button type="button" onClick={onRetry} style={{ ...buttonStyle, marginTop: 8 }}>
          Try again
        </button>
      )}
    </div>
  );
}

// ── Tables kept as "a | b | c" rows ──────────────────────────────────────────
// The stored report keeps its register summaries the way the Claude tools
// return them: a `format` line naming the columns and one string per row.

/** A plain number (not "007", which is a reference). */
const PLAIN_NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?$/;
/** Columns whose numbers are counts or references, not money. */
const NOT_MONEY = /number|no\.|^claims?$|counted|^age|days|times|intervals|^code$|invoice|percent|%/i;

export function PipeTable({ format, rows, empty = "None.", max }: { format: string | undefined; rows: string[] | undefined; empty?: string; max?: number }) {
  if (!rows?.length) return <Note>{empty}</Note>;
  const headers = (format ?? "").split(" | ");
  const shown = max ? rows.slice(0, max) : rows;
  // The free-text column: the title or description if there is one, else the last column.
  const named = ["title", "description", "detail", "notes", "note"].map((name) => headers.findIndex((h) => h.trim().toLowerCase() === name)).find((i) => i >= 0) ?? -1;
  const freeText = named >= 0 ? named : Math.max(headers.length - 1, 0);
  const cells = shown.map((r) => {
    const parts = r.split(" | ");
    // A free-text column may itself contain " | ". Put the extra pieces back into
    // it, so the figures after it stay under their own headings.
    const extra = parts.length - headers.length;
    if (extra <= 0 || headers.length === 0) return parts;
    return [...parts.slice(0, freeText), parts.slice(freeText, freeText + extra + 1).join(" | "), ...parts.slice(freeText + extra + 1)];
  });
  const isMoney = headers.map((h, i) => !NOT_MONEY.test(h) && cells.some((r) => PLAIN_NUMBER.test(r[i] ?? "")) && cells.every((r) => !r[i] || PLAIN_NUMBER.test(r[i])));
  return (
    <div style={{ overflowX: "auto" }}>
      <table className="w-full" style={{ borderCollapse: "collapse" }}>
        <thead>
          <tr>
            {headers.map((h, i) => (
              <th key={i} style={{ ...thStyle, textAlign: isMoney[i] ? "right" : "left" }}>
                {h.charAt(0).toUpperCase() + h.slice(1)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {cells.map((r, ri) => (
            <tr key={ri} style={{ borderTop: ri ? "1px solid var(--hp-border-light)" : "none" }}>
              {headers.map((_, i) => {
                const v = r[i] ?? "";
                // A blank in a money column is not known or not applicable: a dash under the figures, never $0.
                if (isMoney[i] && !v) {
                  return (
                    <td key={i} style={{ ...numStyle, color: "var(--hp-text-muted)" }}>
                      -
                    </td>
                  );
                }
                if (isMoney[i] && v) {
                  const n = Number(v);
                  return (
                    <td key={i} style={{ ...numStyle, color: n < 0 ? "var(--hp-critical)" : "var(--hp-text-primary)" }}>
                      {money(n, v.includes("."))}
                    </td>
                  );
                }
                return (
                  <td key={i} style={{ ...tdStyle, minWidth: v.length > 60 ? 260 : undefined }}>
                    {v === "null" || v === "" ? "-" : v}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {max && rows.length > max && <Note>Showing {max} of {rows.length}.</Note>}
    </div>
  );
}

/** Reads a value out of the stored report's loosely typed sections. */
export function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
export const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
export const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** { format, rows } out of a stored section, or nothing if it was not read. */
export function pipe(v: unknown): { format: string | undefined; rows: string[]; total: number | null } {
  const o = obj(v);
  return { format: typeof o.format === "string" ? o.format : undefined, rows: strArr(o.rows), total: numOrNull(o.total) ?? numOrNull(o.count) };
}

// ── Fetching ─────────────────────────────────────────────────────────────────

export class ApiError extends Error {
  constructor(message: string, readonly hint: string | null, readonly status: number) {
    super(message);
  }
}

/** GET or POST JSON from a Holdpoint route; a failed call throws with the route's own message. */
export async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => null)) as (Record<string, unknown> & { error?: string; hint?: string | null }) | null;
  if (!res.ok) {
    const fallback = res.status === 403 ? "You do not have access to Cost Reports." : res.status === 401 ? "You are signed out. Sign in again." : `The request failed (${res.status}).`;
    throw new ApiError(body?.error ?? fallback, body?.hint ?? null, res.status);
  }
  return body as T;
}
