export const dynamic = "force-dynamic";
// Teste: TTL curto (s-maxage=2), só Cache-Control.
export function GET() {
  return new Response(`b ${Date.now()}`, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=1, s-maxage=2" } });
}
