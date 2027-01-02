"use client";

// ─── How it Works ─────────────────────────────────────────────────────────────
// Two-column layout: sticky sidebar TOC + main content sections.

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import {
  BookOpen, Zap, BarChart2, Layers, ClipboardList, CheckSquare,
  Download, FileText, AlertTriangle, ChevronDown, ChevronRight,
  Users, Shield, HardHat, TrendingUp, Eye, Package, RefreshCw,
} from "lucide-react";
import { DISCIPLINE_GUIDES } from "@/lib/discipline-guides";
import { BANDS, CAP_RULE, DIMENSION_ROWS, FRAMEWORK_DATE, FRAMEWORK_VERSION, NEVER_DEDUCTED, STATE_ROWS } from "@/lib/scoring-guide";

// ── Section config ─────────────────────────────────────────────────────────────

const SECTIONS = [
  { id: "what-is-it",      label: "What is Signal?" },
  { id: "getting-started", label: "Getting Started" },
  { id: "scoring-system",  label: "The Scoring System" },
  { id: "using-dashboard", label: "Using the Dashboard" },
  { id: "understanding-report", label: "Understanding the Report" },
  { id: "tips",            label: "Tips for Site Managers" },
  { id: "reference-doc",       label: "Scoring Guide" },
  { id: "discipline-guides",   label: "Discipline Guides" },
];

// Status colours for the share of points each state earns.
const STATE_COLOUR: Record<string, string> = {
  full: "bg-green-100 text-green-800",
  minor_gap: "bg-green-50 text-green-700",
  partial: "bg-amber-100 text-amber-800",
  declared_only: "bg-amber-100 text-amber-800",
  missing: "bg-red-100 text-red-800",
};

// ── Sub-components ─────────────────────────────────────────────────────────────

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="text-xl font-bold mb-4 pb-2 border-b border-gray-100" style={{ color: "var(--hp-warm-800)" }}>
      {children}
    </h2>
  );
}

function SubHeading({ children }: { children: React.ReactNode }) {
  return <h3 className="text-base font-semibold text-gray-800 mb-3 mt-5">{children}</h3>;
}

function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`bg-white rounded-xl border border-gray-100 shadow-sm p-6 ${className}`}>
      {children}
    </div>
  );
}

function RatingBadge({ band, score, label, description }: {
  band: "compliant" | "minor_gaps" | "significant_gaps" | "critical_risk";
  score: string;
  label: string;
  description: string;
}) {
  const styles = {
    compliant:        { pill: "bg-green-50 text-green-700 border border-green-200",  dot: "bg-green-500" },
    minor_gaps:       { pill: "bg-amber-50 text-amber-700 border border-amber-200",  dot: "bg-amber-500" },
    significant_gaps: { pill: "bg-orange-50 text-orange-700 border border-orange-200", dot: "bg-orange-500" },
    critical_risk:    { pill: "bg-red-50 text-red-700 border border-red-200",         dot: "bg-red-500" },
  };
  const s = styles[band];
  return (
    <div className="flex items-start gap-3 py-3 border-b border-gray-50 last:border-0">
      <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold shrink-0 mt-0.5 ${s.pill}`}>
        {score}
      </span>
      <div>
        <p className="text-sm font-semibold text-gray-800">{label}</p>
        <p className="text-xs text-gray-500 mt-0.5 leading-relaxed">{description}</p>
      </div>
    </div>
  );
}

// Fetches a PDF and saves it. Returns what went wrong, or null.
async function savePdf(url: string, filename: string): Promise<string | null> {
  try {
    const res = await fetch(url);
    if (res.status === 401) return "Sign in with Procore to download this.";
    if (!res.ok) {
      const data = await res.json().catch(() => ({})) as { error?: string };
      return data.error ?? `Download failed (${res.status})`;
    }
    const href = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = href;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(href);
    return null;
  } catch {
    return "Network error, please try again.";
  }
}

// ── Scoring document download button ──────────────────────────────────────────

function ScoringDocDownload() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function download() {
    setBusy(true);
    setError(await savePdf("/api/documents/scoring-guide", `signal-itp-scoring-guide-${FRAMEWORK_VERSION}.pdf`));
    setBusy(false);
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-gray-600 leading-relaxed">
        The whole method on a few pages: tiers, the five dimensions and their points, the states,
        what full needs in each dimension, what never costs points, the bands and worked examples.
        It is built from the same figures the reviews use, so it always matches how ITPs are
        scored today.
      </p>
      <button
        onClick={download}
        disabled={busy}
        className="inline-flex items-center gap-2 rounded-full px-5 py-3 text-sm font-semibold transition-colors disabled:opacity-50"
        style={{ backgroundColor: "var(--hp-orange)", color: "var(--hp-on-orange)" }}
      >
        {busy ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
        Download the ITP scoring guide (PDF)
      </button>
      {error && <p className="text-xs text-red-600">{error}</p>}
      <p className="text-xs text-gray-400">Scoring framework {FRAMEWORK_VERSION}, {FRAMEWORK_DATE}</p>
    </div>
  );
}

// ── Discipline guides download list ───────────────────────────────────────────

function DisciplineGuidesSection() {
  const [downloading, setDownloading] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  async function handleDownload(id: string) {
    setDownloading(id);
    setDownloadError(await savePdf(
      `/api/admin/documents/discipline-guide?id=${encodeURIComponent(id)}`,
      `signal-discipline-guide-${id}.pdf`,
    ));
    setDownloading(null);
  }

  return (
    <div className="mt-6">
      <p className="text-sm text-gray-600 leading-relaxed mb-4">
        Signal picks the trade from the ITP name and adds that trade&apos;s guide to the review.
        Each guide gives examples of strong evidence for D1 to D5 and shows how the common
        situations score. The lists are examples, not a checklist, and where a guide and the
        scoring guide differ, the scoring guide wins.
      </p>
      {downloadError && (
        <p className="mb-3 text-xs text-red-600 rounded-lg border border-red-200 bg-red-50 px-3 py-2">
          {downloadError}
        </p>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: 8 }}>
        {DISCIPLINE_GUIDES.map(guide => (
          <div
            key={guide.id}
            style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12,
                     borderRadius: 12, border: "1px solid var(--hp-border)", backgroundColor: "var(--hp-warm-100)",
                     padding: "8px 12px" }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "center",
                            width: 28, height: 28, borderRadius: 8, background: "#fff",
                            border: "1px solid #D3DAD9", flexShrink: 0 }}>
                <FileText className="h-3.5 w-3.5" style={{ color: "var(--hp-warm-800)" }} />
              </div>
              <p style={{ fontSize: 13, fontWeight: 500, color: "var(--hp-text-primary)",
                          overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", margin: 0 }}>
                {guide.name}
              </p>
            </div>
            <button
              onClick={() => handleDownload(guide.id)}
              disabled={downloading === guide.id}
              style={{ flexShrink: 0, display: "inline-flex", alignItems: "center", gap: 4,
                       borderRadius: 8, border: "1px solid #D3DAD9", background: "#fff",
                       padding: "4px 10px", fontSize: 12, fontWeight: 500, color: "#3B4E54",
                       cursor: downloading === guide.id ? "not-allowed" : "pointer",
                       opacity: downloading === guide.id ? 0.5 : 1 }}
            >
              {downloading === guide.id
                ? <RefreshCw className="h-3 w-3 animate-spin" />
                : <Download className="h-3 w-3" />
              }
              PDF
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Main page ──────────────────────────────────────────────────────────────────

export default function HowItWorksPage() {
  const [activeSection, setActiveSection] = useState("what-is-it");
  const [tocOpen, setTocOpen] = useState(false);
  const observerRef = useRef<IntersectionObserver | null>(null);

  // Intersection observer for active section tracking
  useEffect(() => {
    observerRef.current?.disconnect();
    observerRef.current = new IntersectionObserver(
      entries => {
        const visible = entries
          .filter(e => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible.length > 0) setActiveSection(visible[0].target.id);
      },
      { rootMargin: "-20% 0px -70% 0px", threshold: 0 }
    );
    SECTIONS.forEach(s => {
      const el = document.getElementById(s.id);
      if (el) observerRef.current!.observe(el);
    });
    return () => observerRef.current?.disconnect();
  }, []);

  function scrollTo(id: string) {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
    setTocOpen(false);
  }

  // ── TOC sidebar ────────────────────────────────────────────────────────────

  const TocLinks = () => (
    <nav className="space-y-0.5">
      {SECTIONS.map(s => (
        <button
          key={s.id}
          onClick={() => scrollTo(s.id)}
          className={`w-full text-left px-3 py-2 rounded-lg text-sm transition-colors ${
            activeSection === s.id ? "font-semibold" : "text-gray-500 hover:bg-gray-50"
          }`}
          style={activeSection === s.id ? { backgroundColor: "var(--hp-warm-100)", color: "var(--hp-warm-800)" } : {}}
        >
          {s.label}
        </button>
      ))}
    </nav>
  );

  return (
    <div className="min-h-full" style={{ backgroundColor: "var(--hp-bg)" }}>

      {/* Page hero */}
      <div className="text-white" style={{ background: "linear-gradient(135deg, #0B3A42 0%, #0B3A42 100%)" }}>
        <div className="mx-auto max-w-6xl px-6 py-10">
          <Link
            href="/dashboard"
            className="inline-flex items-center gap-1.5 text-sm transition-colors mb-5"
            style={{ color: "rgba(255,255,255,0.6)" }}
          >
            ← Back to Dashboard
          </Link>
          <div className="flex items-start gap-4">
            <div className="rounded-xl bg-white/10 p-3 shrink-0">
              <BookOpen className="h-6 w-6 text-[#0B3A42]" />
            </div>
            <div>
              <h1 className="text-2xl font-bold mb-1">How It Works</h1>
              <p className="text-sm max-w-xl" style={{ color: "rgba(255,255,255,0.8)" }}>
                Everything you need to know to use Signal: scoring methodology,
                dashboard features, report interpretation, and tips for better QA records.
              </p>
            </div>
          </div>
        </div>
      </div>

      <div className="mx-auto max-w-6xl px-6 py-8">

        {/* Mobile: TOC dropdown */}
        <div className="lg:hidden mb-6">
          <button
            onClick={() => setTocOpen(!tocOpen)}
            className="w-full flex items-center justify-between rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm font-semibold shadow-sm"
            style={{ color: "var(--hp-warm-800)" }}
          >
            <span>Table of Contents</span>
            {tocOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          </button>
          {tocOpen && (
            <div className="mt-1 rounded-xl border border-gray-200 bg-white p-3 shadow-md">
              <TocLinks />
            </div>
          )}
        </div>

        <div className="flex gap-8">

          {/* Desktop: sticky sidebar */}
          <aside className="hidden lg:block w-52 shrink-0">
            <div className="sticky top-6 rounded-xl border border-gray-200 bg-white p-3 shadow-sm">
              <p className="text-[10px] font-semibold uppercase tracking-widest text-gray-400 px-3 pb-2">
                Contents
              </p>
              <TocLinks />
            </div>
          </aside>

          {/* Main content */}
          <main className="flex-1 min-w-0 space-y-10">

            {/* ── 1. What is it ── */}
            <section id="what-is-it" className="scroll-mt-6">
              <Card>
                <SectionHeading>What is Signal?</SectionHeading>
                <p className="text-sm text-gray-600 leading-relaxed mb-6">
                  Signal is a construction QA platform that uses Claude AI to review
                  ITP inspection packages and produce structured quality assessments.
                  It reads the documents attached to a Procore ITP inspection and returns a numeric
                  score, a risk rating, identified evidence gaps, and concrete next actions,
                  giving every inspection a consistent, evidence-based rating.
                </p>
                <div className="grid grid-cols-3 gap-4">
                  {[
                    { icon: <BarChart2 className="h-5 w-5 text-[#0B3A42]" />, stat: "5", label: "Scoring Dimensions" },
                    { icon: <Layers className="h-5 w-5 text-[#0B3A42]" />,    stat: "3", label: "Risk Tiers" },
                    { icon: <Shield className="h-5 w-5 text-[#0B3A42]" />,    stat: "4", label: "Rating Bands" },
                  ].map(({ icon, stat, label }) => (
                    <div key={label} className="text-center rounded-xl bg-[#F6F8F7] border border-gray-100 py-5 px-3">
                      <div className="flex justify-center mb-2">{icon}</div>
                      <p className="text-2xl font-bold" style={{ color: "var(--hp-warm-800)" }}>{stat}</p>
                      <p className="text-xs text-gray-500 mt-0.5">{label}</p>
                    </div>
                  ))}
                </div>
              </Card>
            </section>

            {/* ── 2. Getting Started ── */}
            <section id="getting-started" className="scroll-mt-6">
              <Card>
                <SectionHeading>Getting Started</SectionHeading>
                <div className="space-y-4">
                  {[
                    {
                      icon: <Zap className="h-4 w-4 text-white" />,
                      title: "Connect Procore",
                      desc: "Click Connect to Procore on the home page and log in with your Procore credentials. Only authorised team members connected via Procore can access the tool.",
                    },
                    {
                      icon: <BarChart2 className="h-4 w-4 text-white" />,
                      title: "Open the Dashboard",
                      desc: "Go to Dashboard from the top navigation. The dashboard shows all your projects and the review status of each ITP.",
                    },
                    {
                      icon: <ClipboardList className="h-4 w-4 text-white" />,
                      title: "Select a Project",
                      desc: "Click a project in the left sidebar to load its ITP list. ITPs are grouped by name and filtered by status tab: Closed, In Review, or Open.",
                    },
                    {
                      icon: <Eye className="h-4 w-4 text-white" />,
                      title: "Find an ITP",
                      desc: "Click any ITP row to open the detail panel. You can see its current score (if reviewed), the D1 to D5 breakdown, and any missing evidence.",
                    },
                    {
                      icon: <TrendingUp className="h-4 w-4 text-white" />,
                      title: "Run Review",
                      desc: "Click Run Review in the panel. The tool fetches the ITP form and all attached PDFs from Procore, with up to 10 photos, sends them to Claude, and returns a full QA assessment. This usually takes one to three minutes.",
                    },
                    {
                      icon: <FileText className="h-4 w-4 text-white" />,
                      title: "Read the Report",
                      desc: "Click View Full Report to see the complete report: score, rating band, commercial confidence, D1 to D5 breakdown, missing evidence, key issues, and next actions.",
                    },
                    {
                      icon: <Download className="h-4 w-4 text-white" />,
                      title: "Export PDF",
                      desc: "Use the Export PDF button on the report to save a print-ready version. For bulk exports, select multiple ITPs in the dashboard and use Export PDFs.",
                    },
                  ].map((step, i) => (
                    <div key={i} className="flex gap-4">
                      <div className="flex flex-col items-center shrink-0">
                        <div className="flex h-8 w-8 items-center justify-center rounded-full bg-[#0B3A42] text-xs font-bold text-white shrink-0">
                          {i + 1}
                        </div>
                        {i < 6 && <div className="w-px flex-1 bg-gray-100 mt-2" />}
                      </div>
                      <div className="pb-4">
                        <p className="text-sm font-semibold text-gray-800 mb-1">{step.title}</p>
                        <p className="text-sm text-gray-500 leading-relaxed">{step.desc}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
            </section>

            {/* ── 3. Scoring System ── */}
            <section id="scoring-system" className="scroll-mt-6">
              <Card>
                <SectionHeading>The Scoring System</SectionHeading>

                {/* 3a: Tier Classification */}
                <SubHeading>3a: Tier Classification</SubHeading>
                <p className="text-sm text-gray-600 mb-4 leading-relaxed">
                  Claude places each ITP in one of three tiers by the nature of the work, not the ITP
                  number. The tier sets how many points each dimension is worth.
                </p>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-6">
                  {[
                    {
                      tier: "Tier 1",
                      label: "Structural",
                      risk: "Highest risk",
                      color: "border-red-200 bg-red-50",
                      badge: "bg-red-100 text-red-700",
                      examples: "Concrete pours, reinforcement, formwork, precast, piling, shoring, structural steel, load-bearing masonry",
                    },
                    {
                      tier: "Tier 2",
                      label: "Waterproofing",
                      risk: "High risk",
                      color: "border-amber-200 bg-amber-50",
                      badge: "bg-amber-100 text-amber-700",
                      examples: "Basements, wet areas, balconies, membrane roofs, planter boxes",
                    },
                    {
                      tier: "Tier 3",
                      label: "Standard",
                      risk: "Variable risk",
                      color: "border-[var(--hp-border)] bg-[var(--hp-warm-100)]",
                      badge: "bg-[var(--hp-minor-bg)] text-[var(--hp-minor)]",
                      examples: "Licensed services, envelope, mechanical, finishes",
                    },
                  ].map(t => (
                    <div key={t.tier} className={`rounded-xl border p-4 ${t.color}`}>
                      <div className="flex items-center gap-2 mb-2">
                        <span className={`text-[10px] font-bold rounded-full px-2 py-0.5 ${t.badge}`}>{t.tier}</span>
                        <span className="text-xs text-gray-500">{t.risk}</span>
                      </div>
                      <p className="text-sm font-bold text-gray-800 mb-1">{t.label}</p>
                      <p className="text-xs text-gray-600 leading-relaxed">{t.examples}</p>
                    </div>
                  ))}
                </div>

                {/* 3b: Five dimensions */}
                <SubHeading>3b: Five Scoring Dimensions</SubHeading>
                <p className="text-sm text-gray-600 mb-4 leading-relaxed">
                  Each ITP is scored across five dimensions. The points available in each depend on the
                  tier. Points earned are divided by the points available in the dimensions that apply,
                  to give a score out of 100. Evidence in any format counts: a signed PDF, an email, a
                  photo of a document.
                </p>
                <div className="overflow-x-auto rounded-xl border border-gray-100 mb-6">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="bg-gray-50 border-b border-gray-100">
                        <th className="text-left px-4 py-3 text-xs font-semibold text-gray-700 uppercase tracking-wide w-10">Dim</th>
                        <th className="text-left px-4 py-3 text-xs font-semibold text-gray-700 uppercase tracking-wide">What it covers</th>
                        <th className="text-center px-3 py-3 text-xs font-semibold text-gray-700 uppercase tracking-wide w-16">T1</th>
                        <th className="text-center px-3 py-3 text-xs font-semibold text-gray-700 uppercase tracking-wide w-16">T2</th>
                        <th className="text-center px-3 py-3 text-xs font-semibold text-gray-700 uppercase tracking-wide w-16">T3</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-50">
                      {DIMENSION_ROWS.map(d => (
                        <tr key={d.code} className="hover:bg-gray-50/50">
                          <td className="px-4 py-3 font-bold text-sm align-top" style={{ color: "var(--hp-warm-800)" }}>{d.code}</td>
                          <td className="px-4 py-3 align-top">
                            <p className="font-semibold text-gray-800 text-xs mb-0.5">{d.name}</p>
                            <p className="text-xs text-gray-500 leading-relaxed">{d.covers}</p>
                          </td>
                          <td className="px-3 py-3 text-center text-sm font-semibold text-gray-700 align-top">{d.t1}</td>
                          <td className="px-3 py-3 text-center text-sm font-semibold text-gray-700 align-top">{d.t2}</td>
                          <td className="px-3 py-3 text-center text-sm font-semibold text-gray-700 align-top">{d.t3}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* 3c: Scoring States */}
                <SubHeading>3c: Scoring States</SubHeading>
                <p className="text-sm text-gray-600 mb-3 leading-relaxed">
                  Claude reads the package and gives each dimension one state, with its reason. The system
                  then does the arithmetic, so a score always matches its own breakdown.
                </p>
                <div className="rounded-xl border border-gray-100 overflow-hidden mb-6">
                  {STATE_ROWS.map(s => (
                    <div key={s.state} className="flex items-center gap-4 px-4 py-3 border-b border-gray-50 last:border-0">
                      <span className={`text-xs font-bold rounded-full px-2.5 py-0.5 shrink-0 w-20 text-center ${STATE_COLOUR[s.state] ?? "bg-gray-100 text-gray-600"}`}>
                        {s.share}
                      </span>
                      <div>
                        <span className="text-xs font-semibold text-gray-800">{s.label}</span>
                        <span className="text-xs text-gray-500 ml-2">{s.meaning}</span>
                      </div>
                    </div>
                  ))}
                </div>

                {/* 3d: Rating Bands */}
                <SubHeading>3d: Rating Bands</SubHeading>
                <p className="text-sm text-gray-600 mb-3 leading-relaxed">
                  The score falls into one of four bands. The band is the QA status shown in the dashboard
                  and the report.
                </p>
                <div className="rounded-xl border border-gray-100 p-4">
                  {BANDS.map(b => (
                    <RatingBadge key={b.band} band={b.band} score={b.range} label={b.label} description={b.meaning} />
                  ))}
                </div>
                <p className="text-sm text-gray-600 mt-3 leading-relaxed">{CAP_RULE}</p>

                {/* 3e: Never a deduction */}
                <SubHeading>3e: What Never Costs Points</SubHeading>
                <p className="text-sm text-gray-600 mb-3 leading-relaxed">
                  These are raised as tidy-up actions only. They never lower a dimension.
                </p>
                <ul className="space-y-1.5">
                  {NEVER_DEDUCTED.map(item => (
                    <li key={item} className="flex gap-2 text-sm text-gray-600 leading-relaxed">
                      <span className="mt-2 h-0.5 w-2.5 shrink-0" style={{ backgroundColor: "var(--hp-orange)" }} />
                      {item}
                    </li>
                  ))}
                </ul>
              </Card>
            </section>

            {/* ── 4. Using the Dashboard ── */}
            <section id="using-dashboard" className="scroll-mt-6">
              <Card>
                <SectionHeading>Using the Dashboard</SectionHeading>

                <div className="space-y-5">
                  <div>
                    <SubHeading>Status Tabs: Closed / In Review / Open</SubHeading>
                    <p className="text-sm text-gray-600 leading-relaxed">
                      The three tabs filter which inspections are shown. <strong>Closed</strong> ITPs are
                      the ones to review: the inspection is finished in Procore. <strong>In Review</strong>
                      {" "}shows inspections with that status in Procore. <strong>Open</strong> shows
                      inspections still in progress.
                    </p>
                  </div>

                  <div>
                    <SubHeading>Collapsible ITP Groups</SubHeading>
                    <p className="text-sm text-gray-600 leading-relaxed">
                      ITPs with the same name are grouped together (e.g. all instances of &ldquo;ITP 014 Slab on Ground&rdquo;
                      across different pours). Click the group header to collapse or expand it. The coloured
                      dot next to the group name shows the <em>worst</em> rating among reviewed ITPs in that
                      group, so a red dot means at least one ITP in the group has Critical Risk.
                    </p>
                  </div>

                  <div>
                    <SubHeading>Bulk Select & Bulk Review</SubHeading>
                    <p className="text-sm text-gray-600 leading-relaxed">
                      Use the checkboxes to select multiple ITPs, then use the bulk action bar at the
                      bottom to run reviews on all selected unreviewed ITPs in sequence. This is the most
                      efficient way to review a full project. The tool processes one ITP at a time and
                      shows progress.
                    </p>
                  </div>

                  <div>
                    <SubHeading>Bulk PDF Export</SubHeading>
                    <p className="text-sm text-gray-600 leading-relaxed">
                      Select reviewed ITPs and use Export PDFs to download reports. Choose
                      <strong> Separate files</strong> to open each report in a new browser tab with a
                      print dialog, or <strong>Download as ZIP</strong> to get all reports as HTML files
                      in a single ZIP archive that can be opened in any browser and printed.
                    </p>
                  </div>

                  <div>
                    <SubHeading>Human Score Override</SubHeading>
                    <p className="text-sm text-gray-600 leading-relaxed">
                      Open an ITP detail panel and scroll to Human Override. You can enter an adjusted
                      score (0-100) and a reason. Use this when you know something the review could not see,
                      for example an engineer confirmed by phone. If documents were added to the ITP after
                      the review, run the review again instead. The original score is always kept.
                    </p>
                  </div>

                  <div>
                    <SubHeading>Audit Log</SubHeading>
                    <p className="text-sm text-gray-600 leading-relaxed">
                      Every review run, score override, PDF export and login is recorded. The audit log is
                      open to the account owner only, from the Audit Log link in the project sidebar. It
                      can be filtered by action, user, date or project, and exported as a CSV.
                    </p>
                  </div>
                </div>
              </Card>
            </section>

            {/* ── 5. Understanding the Report ── */}
            <section id="understanding-report" className="scroll-mt-6">
              <Card>
                <SectionHeading>Understanding the Report</SectionHeading>
                <div className="space-y-5">
                  {[
                    {
                      icon: <ClipboardList className="h-4 w-4 text-[#0B3A42]" />,
                      title: "Inspection Header",
                      desc: "Project name, ITP number, tier classification, who closed it, and the inspection reference. Read automatically from the ITP and its attachments.",
                    },
                    {
                      icon: <BarChart2 className="h-4 w-4 text-[#0B3A42]" />,
                      title: "Score and Rating Band",
                      desc: "The score (0 to 100) is the points earned across the dimensions that apply. The band, from Compliant to Critical Risk, is what matters most day to day.",
                    },
                    {
                      icon: <Layers className="h-4 w-4 text-[#0B3A42]" />,
                      title: "D1 to D5 Breakdown",
                      desc: "Each dimension shows its state, the reason for it, and the points earned out of the points available. Dimensions that do not apply are left out of the total.",
                    },
                    {
                      icon: <AlertTriangle className="h-4 w-4 text-[#0B3A42]" />,
                      title: "Missing Evidence",
                      desc: "Specific evidence types that are absent from the bundle, not vague complaints. Each gap says what is missing and why it matters, most important first.",
                    },
                    {
                      icon: <Eye className="h-4 w-4 text-[#0B3A42]" />,
                      title: "Key Issues",
                      desc: "The most significant problems found, each with a title and explanation. These are the issues most likely to cause problems in an audit or defect liability dispute.",
                    },
                    {
                      icon: <CheckSquare className="h-4 w-4 text-[#0B3A42]" />,
                      title: "Next Actions",
                      desc: "Concrete steps to improve the score, not generic advice. Each action is specific to what was found in this inspection package.",
                    },
                    {
                      icon: <Shield className="h-4 w-4 text-[#0B3A42]" />,
                      title: "Commercial Confidence",
                      desc: "A second judgement (High, Medium or Low) given beside the score and never changing it: if this package were audited tomorrow, would the evidence hold up? High means independent verification is present with supporting evidence. Low means verification is missing or the evidence conflicts.",
                    },
                  ].map((item, i) => (
                    <div key={i} className="flex gap-3">
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#F6F8F7] border border-gray-100 shrink-0">
                        {item.icon}
                      </div>
                      <div>
                        <p className="text-sm font-semibold text-gray-800 mb-1">{item.title}</p>
                        <p className="text-sm text-gray-500 leading-relaxed">{item.desc}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
            </section>

            {/* ── 6. Tips for Site Managers ── */}
            <section id="tips" className="scroll-mt-6">
              <Card>
                <SectionHeading>Tips for Site Managers</SectionHeading>
                <div className="space-y-3">
                  {[
                    {
                      icon: <Package className="h-4 w-4" style={{ color: "var(--hp-warm-800)" }} />,
                      tip: "Attach the engineer's own report, certificate or email to the ITP. A ticked box saying the engineer inspected is only a declaration and earns half the points. Attached to the hold point item is clearest, but anywhere in the ITP counts.",
                    },
                    {
                      icon: <HardHat className="h-4 w-4" style={{ color: "var(--hp-warm-800)" }} />,
                      tip: "Attach the concrete strength results for structural pours. Delivery dockets on their own only earn part of the testing points. You do not need every truck docket or slump record once the results are in.",
                    },
                    {
                      icon: <Eye className="h-4 w-4" style={{ color: "var(--hp-warm-800)" }} />,
                      tip: "Take photos before the work is covered. A photo of the steel before the pour says more than a photo of finished concrete. Up to 10 photos are read per review, smallest files first, so a few clear ones beat a hundred.",
                    },
                    {
                      icon: <Users className="h-4 w-4" style={{ color: "var(--hp-warm-800)" }} />,
                      tip: "For waterproofing, record a flood test on a sample of areas: a ticked item with a photo is enough. Not every bathroom or balcony needs its own test. The applicator's certificate or an independent inspection covers verification.",
                    },
                    {
                      icon: <FileText className="h-4 w-4" style={{ color: "var(--hp-warm-800)" }} />,
                      tip: "If an engineer signed off by phone and the paperwork is coming, add a note to the ITP item. A note counts as declared, which is better than nothing. Attach the email when it arrives and run the review again.",
                    },
                    {
                      icon: <TrendingUp className="h-4 w-4" style={{ color: "var(--hp-warm-800)" }} />,
                      tip: "A subcontractor's ITP, mill certificates and product data sheets are never needed for the score. Your own ITP, completed and closed with the evidence attached, is what counts.",
                    },
                  ].map((item, i) => (
                    <div key={i} className="flex gap-3 rounded-xl border border-gray-100 bg-[#F6F8F7] p-4">
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-white border border-gray-200 shrink-0">
                        {item.icon}
                      </div>
                      <p className="text-sm text-gray-600 leading-relaxed">{item.tip}</p>
                    </div>
                  ))}
                </div>
              </Card>
            </section>

            {/* ── 7. Scoring Reference Document ── */}
            <section id="reference-doc" className="scroll-mt-6">
              <Card>
                <SectionHeading>Scoring Guide</SectionHeading>
                <ScoringDocDownload />
              </Card>
            </section>

            {/* ── 8. Discipline Guides ── */}
            <section id="discipline-guides" className="scroll-mt-6">
              <Card>
                <SectionHeading>Discipline Guides</SectionHeading>
                <DisciplineGuidesSection />
              </Card>
            </section>

          </main>
        </div>
      </div>
    </div>
  );
}
