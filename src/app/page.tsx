import { cookies } from "next/headers";
import { readSession } from "@/lib/resolve-token";
import Link from "next/link";
import HoldpointLogo from "@/components/HoldpointLogo";
import UploadPortal from "@/components/UploadPortal";
import ProcoreConnect from "@/components/ProcoreConnect";
import ProcoreImport from "@/components/ProcoreImport";

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const isUnauthorized = params.error === "unauthorized" || params.error === "email_not_allowed";
  const isEmailBlocked = params.error === "email_not_allowed";

  const cookieStore = await cookies();
  const isAuthenticated = !!(await readSession()) || !!cookieStore.get("procore_access_token")?.value;

  // ── Unauthenticated: landing page ──────────────────────────────────────────
  if (!isAuthenticated) {
    return (
      <div className="flex flex-col min-h-full">

        {/* ── Hero ──────────────────────────────────────────────────────────── */}
        <section
          className="flex flex-col items-start justify-center"
          style={{
            background: "linear-gradient(160deg, #06191D 0%, #0B3A42 100%)",
            minHeight: 520,
            padding: "80px max(40px, 8vw)",
          }}
        >
          {isUnauthorized && (
            <div
              className="mb-10 px-5 py-3 text-sm max-w-sm"
              style={{ border: "1px solid rgba(255,100,100,0.3)", backgroundColor: "rgba(220,50,50,0.15)" }}
            >
              <p className="font-semibold" style={{ color: "rgba(255,180,180,1)" }}>Access restricted.</p>
              <p className="text-xs mt-0.5" style={{ color: "rgba(255,160,160,0.8)" }}>
                {isEmailBlocked
                  ? "Access is limited during testing. Contact Jordy to be added."
                  : "Please contact your administrator."}
              </p>
            </div>
          )}

          {/* Logo */}
          <HoldpointLogo variant="dark" size={72} />

          {/* Wordmark */}
          <h1
            className="mt-5 text-white"
            style={{ fontSize: "clamp(48px, 8vw, 88px)", fontWeight: 300, fontStretch: "112%", letterSpacing: "-0.03em", lineHeight: 1 }}
          >
            Holdpoint
          </h1>

          {/* Tagline */}
          <p
            className="mt-4"
            style={{
              fontSize: 18,
              color: "#D5E2E2",
              fontWeight: 400,
            }}
          >
            Quality assurance for Procore inspections
          </p>

          {/* Amber divider */}
          <div
            style={{
              width: 56,
              height: 2,
              backgroundColor: "var(--hp-orange)",
              margin: "28px 0",
            }}
          />

          {/* Description */}
          <p
            style={{
              fontSize: 17,
              color: "#D5E2E2",
              maxWidth: 520,
              lineHeight: 1.6,
              fontWeight: 400,
            }}
          >
            Automated ITP scoring for Procore inspection packages. Know
            what&apos;s missing, what needs fixing, and what can be
            closed.
          </p>

          {/* CTA */}
          <a
            href="/api/auth/login"
            className="mt-8 inline-block transition-opacity hover:opacity-90"
            style={{
              backgroundColor: "var(--hp-orange)",
              color: "var(--hp-on-orange)",
              fontSize: 15,
              fontWeight: 500,
              padding: "16px 28px",
              borderRadius: 99,
            }}
          >
            Connect to Procore
          </a>
        </section>

        {/* ── Stats strip ───────────────────────────────────────────────────── */}
        <div
          className="flex items-start flex-wrap gap-16"
          style={{
            backgroundColor: "var(--hp-surface)",
            borderBottom: "1px solid var(--hp-border)",
            padding: "40px max(40px, 8vw)",
          }}
        >
          {[
            { number: "5",    label: "Evidence dimensions scored" },
            { number: "3",    label: "Risk tiers" },
            { number: "4",    label: "Rating bands" },
            { number: "<60s", label: "Per ITP review" },
          ].map(({ number, label }) => (
            <div key={label} style={{ borderTop: "2px solid var(--hp-petrol)", paddingTop: 12, minWidth: 150 }}>
              <p
                style={{
                  fontSize: 40,
                  fontWeight: 300,
                  color: "var(--hp-petrol)",
                  letterSpacing: "-0.03em",
                  lineHeight: 1,
                }}
              >
                {number}
              </p>
              <p
                style={{
                  fontSize: 13,
                  color: "var(--hp-text-secondary)",
                  marginTop: 6,
                }}
              >
                {label}
              </p>
            </div>
          ))}
        </div>

        {/* ── How it works teaser ───────────────────────────────────────────── */}
        <div
          className="flex-1 flex items-center justify-center"
          style={{ backgroundColor: "var(--hp-bg)" }}
        >
          <Link
            href="/how-it-works"
            className="text-sm font-medium transition-colors"
            style={{ color: "var(--hp-text-secondary)" }}
          >
            Learn how it works →
          </Link>
        </div>

        {/* ── Footer ────────────────────────────────────────────────────────── */}
        <footer
          className="flex items-center justify-between"
          style={{
            backgroundColor: "var(--hp-surface)",
            borderTop: "1px solid var(--hp-border)",
            padding: "20px 48px",
          }}
        >
          <span style={{ fontSize: 12, color: "var(--hp-text-muted)" }}>Holdpoint</span>
          <span style={{ fontSize: 12, color: "var(--hp-text-muted)" }}>Quality assurance for Procore inspections</span>
        </footer>

      </div>
    );
  }

  // ── Authenticated: upload interface ────────────────────────────────────────
  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      {isUnauthorized && (
        <div className="mb-6 rounded-xl px-4 py-3 text-center" style={{ border: "1px solid var(--hp-border)", backgroundColor: "var(--hp-warm-100)" }}>
          <p className="text-sm font-semibold" style={{ color: "var(--hp-warm-800)" }}>Access restricted.</p>
          <p className="text-xs mt-0.5" style={{ color: "var(--hp-text-secondary)" }}>
            Please contact your administrator.
          </p>
        </div>
      )}

      <header className="mb-8 text-center">
        <div className="flex flex-col items-center gap-2 mb-3">
          <HoldpointLogo variant="light" size={32} />
          <p className="text-base font-bold tracking-wide" style={{ color: "var(--hp-warm-800)" }}>Holdpoint</p>
        </div>
        <p className="text-sm max-w-md mx-auto leading-relaxed" style={{ color: "var(--hp-text-secondary)" }}>
          Upload the documents from one inspection package. Claude will identify
          the project details automatically and tell you what&apos;s complete,
          what&apos;s missing, and what to do next.
        </p>
      </header>

      <div className="mb-6">
        <ProcoreConnect />
      </div>

      <ProcoreImport />

      <div className="relative my-8">
        <div className="absolute inset-0 flex items-center">
          <div className="w-full border-t" style={{ borderColor: "var(--hp-border)" }} />
        </div>
        <div className="relative flex justify-center text-xs uppercase">
          <span className="px-3 font-medium tracking-wide" style={{ backgroundColor: "var(--hp-bg)", color: "var(--hp-text-muted)" }}>
            or upload manually
          </span>
        </div>
      </div>

      <UploadPortal />

      <footer className="mt-12 text-center text-xs" style={{ color: "var(--hp-text-muted)" }}>
        Your documents are sent to Claude for analysis only — nothing is stored on
        this server.
      </footer>
    </main>
  );
}
