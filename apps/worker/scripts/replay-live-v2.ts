// Simula o modo ao vivo da análise v2 (docs/analise-v2.md, 4.4) sobre um trecho de um debate já gravado.
// Copia o debate para um slug de teste (v2_live ligado, v2_published desligado), reproduz as falas e as checagens do original
// no ritmo da mídia (dividido por --speed) e roda o laço do LiveV2 como o Pipeline faz. Mede a latência de cada turno e revisão.
// SÓ roda em banco local (mesma guarda do load-dump.ts) e exige DATABASE_URL no ambiente (o .env da raiz aponta para produção).
// Uso: DATABASE_URL=postgres://localhost:5432/debate_local tsx scripts/replay-live-v2.ts --start-min 10 --minutes 6 --speed 5
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import type { QueryResultRow } from "pg";

// DATABASE_URL só vale se veio do ambiente do processo: o dotenv não sobrescreve, mas guardamos antes para recusar se faltar.
const explicitDbUrl = process.env.DATABASE_URL;
const loopLag = monitorEventLoopDelay({ resolution: 20 });
loopLag.enable();
const here = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(here, "../../../.env"), quiet: true });
loadEnv({ path: path.resolve(here, "../.env"), quiet: true });
if (explicitDbUrl) process.env.DATABASE_URL = explicitDbUrl;
process.env.PG_POOL_MAX ??= "6";

const { assertLocalDatabase } = await import("./load-dump.ts");
const db = await import("../src/db.ts");
const { LiveV2, LIVE_V2_EVERY_MS } = await import("../src/v2/live.ts");

const USAGE = `Uso: DATABASE_URL=postgres://localhost:5432/debate_local tsx scripts/replay-live-v2.ts [opções]

  --from <slug>       debate de origem (padrão band-2turno-2026)
  --to <slug>         debate de destino, apagado e recriado (padrão <from>-replay)
  --start-min N       início do trecho, em minutos de mídia (start_ms), padrão 0
  --minutes M         duração do trecho em minutos (padrão: até o fim)
  --speed S           velocidade da reprodução (padrão 1 = tempo real)
  --format "<texto>"  format_hint do debate copiado (opcional)

Só roda com DATABASE_URL exportada no ambiente (não vale a do .env), host localhost/127.0.0.1, banco terminado em "_local"
e porta diferente de 5433 (túnel de produção). Para a avaliação real são precisos OPENROUTER_API_KEY e MODEL_FACTCHECK no ambiente.`;

interface Opts {
  from: string;
  to: string;
  startMin: number;
  minutes: number | null;
  speed: number;
  format: string | null;
}

function parseOpts(argv: string[]): Opts | null {
  const o: Opts = { from: "band-2turno-2026", to: "", startMin: 0, minutes: null, speed: 1, format: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--help" || a === "-h") return null;
    const v = argv[++i];
    if (v === undefined) throw new Error(`falta o valor de ${a}`);
    if (a === "--from") o.from = v;
    else if (a === "--to") o.to = v;
    else if (a === "--start-min") o.startMin = Number(v);
    else if (a === "--minutes") o.minutes = Number(v);
    else if (a === "--speed") o.speed = Number(v);
    else if (a === "--format") o.format = v;
    else throw new Error(`opção desconhecida: ${a}`);
  }
  if (!o.to) o.to = `${o.from}-replay`;
  if (!Number.isFinite(o.startMin) || o.startMin < 0) throw new Error("--start-min inválido");
  if (o.minutes !== null && (!Number.isFinite(o.minutes) || o.minutes <= 0)) throw new Error("--minutes inválido");
  if (!Number.isFinite(o.speed) || o.speed <= 0) throw new Error("--speed inválido");
  if (o.to === o.from) throw new Error("--to não pode ser igual a --from");
  return o;
}

const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const median = (xs: number[]): number => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const sec = (ms: number) => (Number.isFinite(ms) ? (ms / 1000).toFixed(1) : "-");
const mmss = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}`;

type Row = Record<string, any>;

async function main() {
  const opts = parseOpts(process.argv.slice(2));
  if (!opts) {
    console.log(USAGE);
    return;
  }
  // guarda: DATABASE_URL tem de vir do ambiente e apontar para um banco só local
  if (!explicitDbUrl) throw new Error("recusado: exporte DATABASE_URL no ambiente (o .env da raiz aponta para produção e não é usado)");
  const target = assertLocalDatabase(explicitDbUrl);
  const pool = db.getPool();
  const Q = <R extends QueryResultRow = Row>(text: string, params: unknown[] = []) => pool.query<R>(text, params);
  const who = (await Q<{ db: string; port: number | null }>("SELECT current_database() AS db, inet_server_port() AS port")).rows[0]!;
  if (!who.db.endsWith("_local") || who.port === 5433) throw new Error(`recusado: conectou em "${who.db}" (porta ${who.port})`);
  console.log(`banco local: ${target.host}:${target.port}/${target.database}`);

  const startMs = Math.round(opts.startMin * 60_000);
  const endMs = opts.minutes === null ? Number.MAX_SAFE_INTEGER : startMs + Math.round(opts.minutes * 60_000);

  const orig = (await Q("SELECT * FROM debates WHERE slug = $1", [opts.from])).rows[0];
  if (!orig) throw new Error(`debate de origem "${opts.from}" não existe neste banco`);
  const segs = (
    await Q("SELECT * FROM segments WHERE debate_id = $1 AND start_ms >= $2 AND start_ms < $3 ORDER BY end_ms, id", [orig.id, startMs, endMs])
  ).rows;
  if (!segs.length) throw new Error("nenhum segmento no trecho pedido");
  const segIds = segs.map((s) => s.id as number);
  const claims = (await Q("SELECT * FROM claims WHERE segment_id = ANY($1::int[]) AND status = 'done' ORDER BY id", [segIds])).rows;
  const claimsBySeg = new Map<number, Row[]>();
  for (const c of claims) claimsBySeg.set(c.segment_id, [...(claimsBySeg.get(c.segment_id) ?? []), c]);
  const origTurns = (
    await Q("SELECT start_ms, end_ms, person, status, quality FROM turns WHERE debate_id = $1 AND start_ms >= $2 AND start_ms < $3 ORDER BY start_ms", [orig.id, startMs, endMs])
  ).rows;

  // --- cópia do debate (apaga antes só o slug de destino) ---
  await Q("DELETE FROM debates WHERE slug = $1", [opts.to]);
  const copy = (
    await Q(
      `INSERT INTO debates (slug, title, candidates, status, v2_live, v2_published, format_hint)
       VALUES ($1, $2, $3::jsonb, 'idle', true, false, $4) RETURNING id`,
      [opts.to, `${orig.title} (replay)`, JSON.stringify(orig.candidates), opts.format],
    )
  ).rows[0]!;
  const debateId = copy.id as number;
  await Q("INSERT INTO speaker_map (debate_id, label, person, source) SELECT $1, label, person, source FROM speaker_map WHERE debate_id = $2", [debateId, orig.id]);
  const marks = await Q(
    "INSERT INTO question_marks (debate_id, at_ms, question) SELECT $1, at_ms, question FROM question_marks WHERE debate_id = $2 AND at_ms >= $3 AND at_ms < $4",
    [debateId, orig.id, startMs, endMs],
  );
  console.log(
    `origem "${opts.from}" (id ${orig.id}) → destino "${opts.to}" (id ${debateId}); trecho ${mmss(startMs)}–${opts.minutes === null ? "fim" : mmss(endMs)}, ` +
      `${segs.length} segmentos, ${claims.length} checagens prontas, ${marks.rowCount ?? 0} marca(s) de pergunta, ${origTurns.length} turno(s) no original, velocidade ${opts.speed}x`,
  );
  if (!process.env.OPENROUTER_API_KEY) console.log("AVISO: sem OPENROUTER_API_KEY, o LiveV2 não avalia nada (só a reprodução é exercitada)");

  // --- reprodução ---
  const live = new LiveV2(debateId);
  let aborted = false;
  process.once("SIGINT", () => {
    aborted = true;
    console.log("\nSIGINT: encerrando limpo (nova interrupção força a saída)...");
    process.once("SIGINT", () => process.exit(130));
  });

  const segWall = new Map<number, number>(); // id novo do segmento → hora de parede da inserção
  const claimWall = new Map<number, number>(); // id novo da claim → idem
  const claimIdMap = new Map<number, number>(); // id original → novo
  const turnDoneAt = new Map<number, number>(); // start_ms do turno → primeira vez vista com status final
  const reviewAt = new Map<number, number>(); // claim_id novo → primeira vez vista
  let polling = false;
  const poll = async () => {
    if (polling) return;
    polling = true;
    try {
      const now = Date.now();
      const ts = await Q("SELECT start_ms, status FROM turns WHERE debate_id = $1", [debateId]);
      for (const t of ts.rows) if (t.status !== "pending" && !turnDoneAt.has(Number(t.start_ms))) turnDoneAt.set(Number(t.start_ms), now);
      const rs = await Q("SELECT claim_id FROM claim_reviews WHERE debate_id = $1", [debateId]);
      for (const r of rs.rows) if (!reviewAt.has(r.claim_id)) reviewAt.set(r.claim_id, now);
    } catch {
      /* a próxima leitura repete */
    } finally {
      polling = false;
    }
  };

  const insertSegment = async (s: Row) => {
    const id = (
      await Q(
        `INSERT INTO segments (debate_id, speaker_label, speaker_override, speaker_ai, speaker_ai_reason, start_ms, end_ms, text, sentences, quality, analysis_status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11) RETURNING id`,
        [
          debateId, s.speaker_label, s.speaker_override, s.speaker_ai, s.speaker_ai_reason, s.start_ms, s.end_ms, s.text,
          JSON.stringify(s.sentences ?? []), s.quality == null ? null : JSON.stringify(s.quality), s.analysis_status,
        ],
      )
    ).rows[0]!.id as number;
    segWall.set(id, Date.now());
    // checagem pronta chega junto da fala (adiantada: no mundo real viria alguns segundos depois)
    for (const c of claimsBySeg.get(s.id) ?? []) {
      const nid = (
        await Q(
          `INSERT INTO claims (debate_id, segment_id, start_ms, quote, claim, duplicate_of, status, verdict, explanation, sources, confidence, edited_by_editor, check_ms)
           VALUES ($1,$2,$3,$4,$5,$6,'done',$7,$8,$9::jsonb,$10,$11,$12) RETURNING id`,
          [
            debateId, id, c.start_ms, c.quote, c.claim, c.duplicate_of ? (claimIdMap.get(c.duplicate_of) ?? null) : null,
            c.verdict, c.explanation, JSON.stringify(c.sources ?? []), c.confidence, c.edited_by_editor, c.check_ms,
          ],
        )
      ).rows[0]!.id as number;
      claimIdMap.set(c.id, nid);
      claimWall.set(nid, Date.now());
    }
    return id;
  };

  const t0 = Date.now();
  const lastEnd = Math.max(...segs.map((s) => Number(s.end_ms)));
  let next = 0;
  let lastTick = 0;
  let lastPoll = 0;
  let lastPrint = 0;
  while (!aborted) {
    const now = Date.now();
    const mediaNow = startMs + (now - t0) * opts.speed;
    while (next < segs.length && Number(segs[next]!.end_ms) <= mediaNow) await insertSegment(segs[next++]!);
    if (now - lastPoll >= 1000) {
      lastPoll = now;
      void poll();
    }
    if (now - lastTick >= LIVE_V2_EVERY_MS) {
      lastTick = now;
      void live.tick();
    }
    if (now - lastPrint >= 30_000) {
      lastPrint = now;
      console.log(`  mídia ${mmss(Math.min(mediaNow, lastEnd))}/${mmss(lastEnd)}  segmentos ${next}/${segs.length}  turnos vistos ${turnDoneAt.size}  revisões ${reviewAt.size}  atraso do laço máx ${Math.round(loopLag.max / 1e6)} ms`);
      loopLag.reset();
    }
    if (next >= segs.length) break;
    await sleepMs(200);
  }

  // --- encerramento, como o pipeline: volta final que fecha tudo e espera as avaliações ---
  const FINAL_MS = 180_000;
  if (aborted) {
    live.close();
    await live.drain(10_000);
  } else {
    console.log("fim do trecho: volta final e espera das avaliações (até 3 min)...");
    const poller = setInterval(() => void poll(), 1000);
    const ok = await live.finalize(FINAL_MS);
    await live.tick(true); // revisões que dependiam de outras (duplicata espera a raiz)
    const ok2 = await live.drain(60_000);
    clearInterval(poller);
    live.close();
    if (!ok || !ok2) console.log("AVISO: ainda havia avaliações pendentes ao fim do prazo");
  }
  await poll();
  while (polling) await sleepMs(50);

  // --- relatório ---
  const turns = (await Q("SELECT * FROM turns WHERE debate_id = $1 ORDER BY start_ms", [debateId])).rows;
  const reviews = (await Q("SELECT claim_id, verdict, changed FROM claim_reviews WHERE debate_id = $1", [debateId])).rows;
  const lastSegWall = (t: Row): number => Math.max(...(t.segment_ids as number[]).map((id) => segWall.get(id) ?? 0));
  const lat = new Map<number, number>();
  for (const t of turns) {
    const done = turnDoneAt.get(Number(t.start_ms));
    const lw = lastSegWall(t);
    if (t.status === "done" && done && lw) lat.set(Number(t.start_ms), Math.max(0, done - lw));
  }
  const lats = [...lat.values()];
  const rlats = reviews.map((r) => (reviewAt.get(r.claim_id) ?? 0) - (claimWall.get(r.claim_id) ?? 0)).filter((x) => x > 0 && Number.isFinite(x));
  const count = (st: string) => turns.filter((t) => t.status === st).length;
  console.log(`\n=== resultado (${opts.speed}x; latência em segundos de relógio; mídia = latência x velocidade) ===`);
  console.log(`turnos: ${turns.length} (done ${count("done")}, error ${count("error")}, obsolete ${count("obsolete")}, pending ${count("pending")})`);
  console.log(`latência do turno: mediana ${sec(median(lats))}s, máxima ${sec(lats.length ? Math.max(...lats) : NaN)}s` + (opts.speed !== 1 ? ` (em tempo de mídia: mediana ${sec(median(lats) * opts.speed)}s, máxima ${sec(lats.length ? Math.max(...lats) * opts.speed : NaN)}s)` : ""));
  console.log(`revisões: ${reviews.length} de ${claims.length} checagens (veredito mudou em ${reviews.filter((r) => r.changed).length}); latência mediana ${sec(median(rlats))}s, máxima ${sec(rlats.length ? Math.max(...rlats) : NaN)}s`);

  const origByStart = new Map(origTurns.map((t) => [Number(t.start_ms), t]));
  const pad = (v: unknown, n: number) => String(v ?? "-").slice(0, n).padEnd(n);
  console.log("\ninício  fim     pessoa      fonte-perg  bloco        evas(orig) partes  de             lat(s)  status");
  for (const t of turns) {
    const q = (t.quality ?? {}) as Row;
    const o = origByStart.get(Number(t.start_ms));
    const oe = o?.quality?.evasion;
    const parts = q.question_parts ? `${q.parts_answered}/${q.question_parts.length}` : "-";
    console.log(
      `${pad(mmss(Number(t.start_ms)), 7)} ${pad(mmss(Number(t.end_ms)), 7)} ${pad(t.person, 11)} ${pad(q.question_source, 11)} ${pad(q.block, 12)} ` +
        `${pad(q.evasion !== undefined ? `${q.evasion} (${oe ?? (o ? "?" : "sem")})` : "-", 10)} ${pad(parts, 7)} ${pad(q.question_from, 14)} ${pad(lat.has(Number(t.start_ms)) ? sec(lat.get(Number(t.start_ms))!) : "-", 7)} ${t.status}`,
    );
  }

  // comparação com os turnos do debate original no mesmo trecho
  const rByStart = new Map(turns.filter((t) => t.status === "done").map((t) => [Number(t.start_ms), t]));
  const both = origTurns.filter((o) => o.status === "done" && rByStart.has(Number(o.start_ms)));
  const diffs = both.map((o) => Math.abs(Number(o.quality?.evasion) - Number(rByStart.get(Number(o.start_ms))!.quality?.evasion))).filter(Number.isFinite);
  const onlyOrig = origTurns.filter((o) => o.status === "done" && !rByStart.has(Number(o.start_ms)));
  const onlyReplay = [...rByStart.keys()].filter((k) => !origByStart.has(k));
  console.log(
    `\nvs original: ${both.length} turnos com o mesmo start_ms; evasão igual em ${diffs.filter((d) => d === 0).length}, diferença <= 1 em ${diffs.filter((d) => d <= 1).length}, ` +
      `diferença média ${diffs.length ? (diffs.reduce((a, b) => a + b, 0) / diffs.length).toFixed(2) : "-"}; só no original: ${onlyOrig.length}; só no replay: ${onlyReplay.length}`,
  );
  if (onlyOrig.length) console.log(`  só no original (start): ${onlyOrig.map((o) => mmss(Number(o.start_ms))).join(", ")}`);
  if (onlyReplay.length) console.log(`  só no replay (start): ${onlyReplay.map((k) => mmss(k)).join(", ")}`);
  console.log(`\ndebate de teste: "${opts.to}" (id ${debateId}), v2_live=true, v2_published=false`);
}

main()
  .catch((e) => {
    console.error(`ERRO: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.closePool().catch(() => undefined);
    // chamadas ao modelo ainda na fila do LiveV2 (close só impede novas) não podem segurar o processo
    process.exit(process.exitCode ?? 0);
  });
