import type { Metadata, Viewport } from "next";
import "@fontsource/caveat/500.css";
import "@fontsource/caveat/700.css";
import "@fontsource/patrick-hand/400.css";
import "@fontsource/ranchers/400.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Point Point",
  description: "Mets tes points vite et forme le plus de carrés pour gagner !",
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
