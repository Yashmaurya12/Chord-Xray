import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Chord X-Ray — Analog Stem & Fretboard Studio",
  description:
    "Separate songs into 4 stems, inspect chord progressions, and practice with a 60fps hardware-synced scrolling fretboard.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-[#141312] text-[#EAE5DC] selection:bg-[#D4845A]/30 selection:text-[#EAE5DC]">
        {children}
      </body>
    </html>
  );
}
