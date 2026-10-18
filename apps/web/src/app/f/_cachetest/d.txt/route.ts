export const dynamic = "force-dynamic";
// Teste: TTL longo + Vary só Accept-Encoding.
export function GET() {
  return new Response(`d ${Date.now()}`, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=60", Vary: "Accept-Encoding" } });
}
