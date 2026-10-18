export const dynamic = "force-dynamic";
// Teste: TTL longo + Content-Length explícito.
export function GET() {
  const body = `c ${Date.now()}`;
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=60", "Content-Length": String(Buffer.byteLength(body)) } });
}
