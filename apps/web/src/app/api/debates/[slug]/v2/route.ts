import { getV2Cached, getV2Fresh } from "@/lib/feed";
import { cachedJson, fail, json, requireEditor, type CachePolicy } from "@/lib/http";
import { SLUG_RE } from "@/lib/validate";

export const dynamic = "force-dynamic";

/** Base da v2 publicada: o feed leva as mudanças depois, então 60 s no navegador e na CDN bastam. */
const V2_CACHE: CachePolicy = { maxAge: 60, sMaxAge: 60, staleWhileRevalidate: 0 };

/**
 * Base da análise v2 do debate (turnos avaliados e checagens revisadas).
 * Só com `debates.v2_published`; antes disso, só o editor (token no cabeçalho) vê, como prévia e sem cache.
 * O visitante comum recebe a base pelo snapshot do feed; esta rota serve sobretudo à prévia do editor.
 * A resposta pública tem cache em memória de poucos segundos (ver getV2Cached).
 */
export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!SLUG_RE.test(slug)) return fail(404, "Debate não encontrado.");
  // Sem token, ou com token errado, é só um visitante.
  const editor = req.headers.has("x-editor-token") && requireEditor(req) === null;

  if (editor) {
    const payload = await getV2Fresh(slug, true);
    if (!payload) return fail(404, "Análise v2 não encontrada.");
    return json(payload, 200, { "Cache-Control": "no-store" });
  }
  const packed = await getV2Cached(slug);
  // 404 sem cache de CDN: o mesmo endereço serve a prévia do editor.
  if (!packed) return fail(404, "Análise v2 não encontrada.");
  return cachedJson(req, packed, V2_CACHE);
}
