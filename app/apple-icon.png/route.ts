import { APPLE_ICON } from "@/lib/appleicon";
export function GET() {
  return new Response(Buffer.from(APPLE_ICON, "base64"), { headers: { "content-type": "image/png", "cache-control": "public, max-age=31536000, immutable" } });
}
