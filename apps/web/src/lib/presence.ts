import { query } from "./db";
import { PRESENCE_TTL_S } from "./audience";

// A contagem é compartilhada entre réplicas via Postgres; cache só da leitura, por 2 s.
const counts = new Map<number, { expires: number; promise: Promise<number> }>();
let cleanupAfter = 0;

function countVisitors(debateId: number): Promise<number> {
  const cached = counts.get(debateId);
  if (cached && cached.expires > Date.now()) return cached.promise;
  const entry = {
    expires: Date.now() + 2000,
    promise: query<{ count: number }>(
      `SELECT count(*)::integer AS count FROM debate_visitors
       WHERE debate_id = $1 AND last_seen > now() - make_interval(secs => $2)`,
      [debateId, PRESENCE_TTL_S],
    ).then((rows) => rows[0].count),
  };
  counts.set(debateId, entry);
  entry.promise.catch(() => {
    if (counts.get(debateId) === entry) counts.delete(debateId);
  });
  // Debates encerrados/antigos não ficam ocupando o cache indefinidamente.
  for (const [id, value] of counts) if (value.expires < Date.now()) counts.delete(id);
  return entry.promise;
}

/** Um heartbeat por navegador/debate; o cliente nunca informa a contagem. */
export async function recordVisitor(debateId: number, visitorId: string): Promise<number> {
  await query(
    `INSERT INTO debate_visitors (debate_id, visitor_id, last_seen) VALUES ($1, $2, now())
     ON CONFLICT (debate_id, visitor_id) DO UPDATE SET last_seen = now()`,
    [debateId, visitorId],
  );
  // Limpeza no máximo uma vez por minuto por processo, sem afetar as revisões do feed.
  if (Date.now() >= cleanupAfter) {
    cleanupAfter = Date.now() + 60_000;
    await query(`DELETE FROM debate_visitors WHERE last_seen < now() - interval '1 day'`);
  }
  return countVisitors(debateId);
}
