import { json } from "@/lib/http";
import { guard } from "@/lib/redacao-http";

export const dynamic = "force-dynamic";

/** Quem sou eu: valida o token (do ambiente ou de `editors`) e devolve nome e papel. */
export async function GET(req: Request) {
  const who = await guard(req);
  if (who instanceof Response) return who;
  return json({ name: who.name, role: who.role });
}
