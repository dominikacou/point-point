import type { MetadataRoute } from "next";
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Point Point", short_name: "Point Point",
    description: "Mets tes points vite et forme le plus de carrés pour gagner !",
    start_url: "/", display: "standalone", background_color: "#2b1a12", theme_color: "#2b1a12",
    icons: [
      { src: "/icon-192", sizes: "192x192", type: "image/png" },
      { src: "/icon-512", sizes: "512x512", type: "image/png" },
    ],
  };
}
