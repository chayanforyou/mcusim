import type { Metadata, Viewport } from "next";
import { BRAND, logoSvg } from "@/lib/brand";
import { rotateHintScript } from "@/lib/rotateHint";
import "./globals.css";

export const metadata: Metadata = {
  title: "mcusim",
  description: "Analog, digital and microcontroller circuit simulator in the browser.",
  // Drawn from the brand constant, so it cannot go stale after a rebrand; inline,
  // so a static export under a base path needs no icon route.
  icons: { icon: `data:image/svg+xml,${encodeURIComponent(logoSvg(BRAND))}` },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#e2e4e7" },
    { media: "(prefers-color-scheme: dark)", color: "#101418" },
  ],
};

/** The one brand value as `--brand`; the accent tokens in globals.css derive from it. */
const brandStyle = `:root{--brand:${BRAND}}`;

/** Applies the saved (or system) theme before first paint to avoid a flash. */
const themeScript = `try{var t=localStorage.getItem("mcusim-theme");if(t==="dark"||(!t&&matchMedia("(prefers-color-scheme: dark)").matches))document.documentElement.classList.add("dark")}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className="h-full antialiased">
      <head>
        <style dangerouslySetInnerHTML={{ __html: brandStyle }} />
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        <script dangerouslySetInnerHTML={{ __html: rotateHintScript }} />
      </head>
      <body className="h-full overflow-hidden">{children}</body>
    </html>
  );
}
