import type { Metadata, Viewport } from "next";
import "@fontsource/patrick-hand/400.css";
import "@fontsource/ranchers/400.css";
import "@fontsource/caveat/700.css";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://pointpoint.space"),
  title: "Point Point",
  description: "Mets tes points vite et forme le plus de carrés pour gagner !",
  openGraph: {
    title: "Point Point",
    description: "Mets tes points vite et forme le plus de carrés pour gagner !",
    url: "https://pointpoint.space",
    siteName: "Point Point",
    images: [{ url: "/og", width: 1200, height: 630, alt: "Point Point" }],
    type: "website",
  },
  icons: { apple: "/apple-icon.png" },
  twitter: {
    card: "summary_large_image",
    title: "Point Point",
    description: "Mets tes points vite et forme le plus de carrés pour gagner !",
    images: ["/og"],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fr" data-theme="day">
      <body>{children}</body>
    </html>
  );
}
