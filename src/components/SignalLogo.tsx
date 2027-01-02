// ── Signal logo mark ──────────────────────────────────────────────────────────
// Three rising bars, the last one orange. The same mark as the Signal Building
// Consultants website.
// variant="light"  → petrol bars, for light backgrounds
// variant="dark"   → white bars, for dark backgrounds

export default function SignalLogo({
  variant = "light",
  size = 32,
}: {
  variant?: "light" | "dark";
  size?: number;
}) {
  const bars = variant === "light" ? "#0B3A42" : "#FFFFFF";
  return (
    <svg
      width={(size * 92) / 96}
      height={size}
      viewBox="0 0 92 96"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      style={{ flex: "none" }}
    >
      <path fill={bars} d="M0 62h24v34H0zM34 34h24v62H34z" />
      <path fill="#FF5A1F" d="M68 0h24v96H68z" />
    </svg>
  );
}

/** The mark with the name beside it: "Signal" over "Building Consultants". */
export function SignalBrand({
  variant = "dark",
  size = 26,
}: {
  variant?: "light" | "dark";
  size?: number;
}) {
  const ink = variant === "light" ? "#0B1D21" : "#FFFFFF";
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: Math.round(size * 0.36), color: ink, whiteSpace: "nowrap" }}>
      <SignalLogo variant={variant} size={size} />
      <span style={{ fontSize: size * 0.74, fontWeight: 700, lineHeight: 0.95, letterSpacing: "-0.02em" }}>
        Signal
        <span style={{ display: "block", fontSize: Math.max(9, size * 0.385), fontWeight: 500, lineHeight: 1, letterSpacing: 0, marginTop: size * 0.14 }}>
          Building Consultants
        </span>
      </span>
    </span>
  );
}
