import { ICON512 } from "@/lib/icon512";
export function GET() {
  return new Response(Buffer.from(ICON512, "base64"), { headers: { "content-type": "image/png", "cache-control": "public, max-age=31536000, immutable" } });
}
