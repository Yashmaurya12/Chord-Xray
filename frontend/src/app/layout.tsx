import type { Metadata, Viewport } from "next";
import "./globals.css";
import { OfflineStatus } from "@/components/OfflineStatus";

export const metadata: Metadata = {
  title: "Chord X-Ray — Analog Stem & Fretboard Studio",
  description:
    "Separate songs into 4 stems, inspect chord progressions, and practice with a 60fps hardware-synced scrolling fretboard.",
  manifest: "/manifest.webmanifest",
};

export const viewport: Viewport = { themeColor: "#141312", colorScheme: "light dark" };

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-[#141312] text-[#EAE5DC] selection:bg-[#D4845A]/30 selection:text-[#EAE5DC]">
        <OfflineStatus />
        {children}
      </body>
    </html>
  );
}
