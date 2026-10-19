import { json } from "@/lib/http";
import { guard } from "@/lib/redacao-http";
import { listQueue, parseQueueFilters } from "@/lib/factchecks-editor";

export const dynamic = "force-dynamic";

/**
 * Fila da redação. Sem since_rev: a lista do status pedido, com contadores e temas.
 * Com since_rev: só o que mudou desde então (de qualquer status, para o cliente tirar da aba o que saiu dela).
 */
export async function GET(req: Request) {
  const who = await guard(req);
  if (who instanceof Response) return who;
  const filters = parseQueueFilters(new URL(req.url).searchParams, who);
  return json(await listQueue(filters));
}
