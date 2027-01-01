import type { Metadata } from "next";
import { Archivo } from "next/font/google";
import "./globals.css";
import GlobalNav from "@/components/GlobalNav";

const archivo = Archivo({ subsets: ["latin"], axes: ["wdth"], variable: "--font-archivo", display: "swap" });

export const metadata: Metadata = {
  title: "Holdpoint — Fleek Constructions",
  description: "AI-powered ITP quality assurance for construction projects",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={archivo.variable}>
      <body className="flex flex-col h-screen bg-[#F6F8F7] text-[#0B1D21] antialiased">
        <GlobalNav />
        <div className="flex-1 min-h-0 overflow-y-auto">
          {children}
        </div>
      </body>
    </html>
  );
}
