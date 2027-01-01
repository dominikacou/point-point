import { OG_PNG_BASE64 } from "@/lib/og";

export function GET() {
  return new Response(Buffer.from(OG_PNG_BASE64, "base64"), {
    headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" },
  });
}
