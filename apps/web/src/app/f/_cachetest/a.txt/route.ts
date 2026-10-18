export const dynamic = "force-dynamic";
// Teste de cache da Cloudflare: TTL longo, só Cache-Control.
export function GET() {
  return new Response(`a ${Date.now()}`, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=60" } });
}
