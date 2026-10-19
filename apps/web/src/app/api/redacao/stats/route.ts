import { json } from "@/lib/http";
import { guard } from "@/lib/redacao-http";
import { getStats } from "@/lib/factchecks-editor";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const who = await guard(req);
  if (who instanceof Response) return who;
  return json(await getStats());
}
