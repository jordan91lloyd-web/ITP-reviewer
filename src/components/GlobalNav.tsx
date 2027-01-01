"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import HoldpointLogo from "@/components/HoldpointLogo";

interface ProcoreUser {
  name?: string;
  login?: string;
}

export default function GlobalNav() {
  const [user, setUser] = useState<ProcoreUser | null>(null);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    fetch("/api/auth/me")
      .then(r => r.json())
      .then(data => {
        if (data?.authenticated) setUser(data.user ?? {});
        setChecked(true);
      })
      .catch(() => setChecked(true));
  }, []);

  return (
    <nav className="h-14 flex items-center px-6 shrink-0 z-10 print:hidden" style={{ backgroundColor: "var(--hp-deep)" }}>
      <div className="flex items-center justify-between w-full max-w-screen-2xl mx-auto">
        {/* Logo */}
        <Link href="/" className="flex items-center gap-2.5">
          <HoldpointLogo variant="dark" size={24} />
          <span style={{ fontSize: 16, fontWeight: 700, color: "#fff", letterSpacing: "-0.01em" }}>Holdpoint</span>
        </Link>

        {/* Nav links + auth */}
        <div className="flex items-center gap-5">
          <Link
            href="/dashboard"
            className="text-sm transition-colors font-medium text-[#D5E2E2] hover:text-white"
          >
            Dashboard
          </Link>
          <Link
            href="/how-it-works"
            className="text-sm transition-colors font-medium text-[#D5E2E2] hover:text-white"
          >
            How it works
          </Link>

          {checked && (
            user ? (
              <div className="flex items-center gap-3 pl-4" style={{ borderLeft: "1px solid rgba(255,255,255,0.18)" }}>
                <span className="text-xs font-medium text-[#D5E2E2]">
                  {user.name ?? user.login ?? "Connected"}
                </span>
                <a
                  href="/api/auth/logout"
                  className="text-xs transition-colors text-[#D5E2E2]/70 hover:text-white"
                >
                  Disconnect
                </a>
              </div>
            ) : (
              <a
                href="/api/auth/login"
                className="rounded-full px-4 py-2 text-xs font-medium transition-opacity hover:opacity-90"
                style={{ backgroundColor: "var(--hp-orange)", color: "var(--hp-on-orange)" }}
              >
                Connect to Procore
              </a>
            )
          )}
        </div>
      </div>
    </nav>
  );
}
