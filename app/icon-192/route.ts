import { ICON192 } from "@/lib/icon192";
export function GET() {
  return new Response(Buffer.from(ICON192, "base64"), { headers: { "content-type": "image/png", "cache-control": "public, max-age=31536000, immutable" } });
}
