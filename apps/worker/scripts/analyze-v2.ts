// Análise v2 de um debate já transcrito: agrupa as falas em turnos, avalia cada turno (rubrica) e revisa as checagens.
// Idempotente; não depende do worker rodando. Especificação: docs/analise-v2.md.
// Uso: pnpm --filter worker exec tsx scripts/analyze-v2.ts --slug <slug> [opções]   (sem argumentos, mostra a ajuda)
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import pLimit from "p-limit";
import { resolveSpeaker, type Verdict } from "@debate/shared";
import * as db from "../src/db.ts";
import { errMsg, log } from "../src/log.ts";
import { parseArgs, type Args } from "../src/v2/cli.ts";
import { buildTurns, type DraftTurn } from "../src/v2/turns.ts";
import { RUBRIC_CONCURRENCY, rubricModel } from "../src/v2/rubric.ts";
import {
  Q,
  duplicateReview,
  evaluateAndSaveTurn,
  loadReviewState,
  loadRunCtx,
  loadTurnRows,
  makeReviewer,
  markTurnsObsolete,
  planTurns,
  reviewsToDo,
  saveReview,
  saveTurn,
  upToDate,
  type RunCtx,
} from "../src/v2/run.ts";
import { REVIEW_CONCURRENCY, findIncoherences, reviewModel, type ReviewData, type ReviewPlan } from "../src/v2/review.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
// .env da raiz do monorepo (apps/worker/scripts → ../../../.env); variáveis já exportadas têm prioridade.
loadEnv({ path: path.resolve(here, "../../../.env"), quiet: true });
loadEnv({ path: path.resolve(here, "../.env"), quiet: true });

const USAGE = `Análise v2 de um debate já transcrito (docs/analise-v2.md).

Uso:
  pnpm --filter worker exec tsx scripts/analyze-v2.ts --slug <slug> [opções]

Opções:
  --slug <slug>   debate a analisar (obrigatório)
  --turns         só agrupa e avalia os turnos
  --reviews       só revisa as checagens
                  (sem --turns nem --reviews, faz os dois)
  --limit N       avalia no máximo N turnos e revisa no máximo N checagens nesta execução
  --dry           agrupa e imprime os turnos (e o plano das revisões); não chama o modelo nem grava
  --force         reavalia turnos já 'done' e refaz revisões existentes
  --publish       libera a v2 no site (debates.v2_published = true)
  --unpublish     esconde a v2 do site (v2_published = false)
                  (--publish/--unpublish sozinhos só mudam essa coluna; sem análise)

Banco: DATABASE_URL do ambiente ou do .env da raiz. Atenção: o .env aponta para o túnel de PRODUÇÃO (porta 5433).
Contra produção durante a live, use PG_POOL_MAX=2 (padrão 3): o proxy aceita só 5 sessões e o worker já usa o seu pool.
Modelos: MODEL_RUBRIC (padrão anthropic/claude-sonnet-5.5) para os turnos, MODEL_FACTCHECK para as revisões.
`;

let args: Args;
try {
  args = parseArgs(process.argv.slice(2));
} catch (e) {
  console.error(`${errMsg(e)}\n\n${USAGE}`);
  process.exit(2);
}
if (args.help) {
  console.log(USAGE);
  process.exit(0);
}
const slug = args.slug!;
const limit = args.limit;
const dry = args.dry;
const force = args.force;
const publishFlag = args.publish || args.unpublish;
const publishOnly = publishFlag && !args.turns && !args.reviews;
const doTurns = !publishOnly && (args.turns || !args.reviews);
const doReviews = !publishOnly && (args.reviews || !args.turns);

// ---------- banco ----------

function describeTarget(): string {
  try {
    const u = new URL(process.env.DATABASE_URL ?? "");
    const port = u.port || "5432";
    return `${u.hostname}:${port}${u.pathname}${port === "5433" ? "  ← TÚNEL DE PRODUÇÃO" : ""}`;
  } catch {
    return "(DATABASE_URL ausente ou inválida)";
  }
}

const clock = (ms: number) => {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const oneLine = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n) + "…" : t;
};
// ---------- turnos ----------

async function runTurns(ctx: RunCtx): Promise<void> {
  const { debate, candidates, segments } = ctx;
  const drafts = buildTurns(segments, ctx.maps, candidates);
  const existing = await loadTurnRows(debate.id);
  const byStart = new Map(existing.map((e) => [e.start_ms, e]));
  const { needs, stale } = planTurns(drafts, existing, { force });
  const todo = needs.slice(0, limit);
  const byId = new Map(segments.map((s) => [s.id, s]));

  log("turnos", `${drafts.length} turno(s) agrupado(s); ${existing.length} já gravado(s); ${needs.length} a avaliar${todo.length < needs.length ? ` (${todo.length} nesta execução, por --limit)` : ""}; ${stale.length} obsoleto(s) a marcar`);

  if (dry) {
    console.log("\n#  | banco | pessoa | início | duração | segmentos | início do texto");
    drafts.forEach((d, i) => {
      const e = byStart.get(d.start_ms);
      const text = d.segment_ids.map((id) => byId.get(id)?.text ?? "").join(" ");
      const state = !e ? "novo" : needs.includes(d) ? `${e.id}*` : String(e.id);
      console.log(`${String(i + 1).padStart(3)} | ${state.padEnd(5)} | ${d.person.padEnd(8)} | ${clock(d.start_ms).padStart(6)} | ${String(Math.round((d.end_ms - d.start_ms) / 1000)).padStart(4)} s | [${d.segment_ids.join(",")}] | ${oneLine(text, 80)}`);
    });
    console.log(`\n(* = seria reavaliado; ${stale.length} turno(s) gravado(s) ficaria(m) 'obsolete': ${stale.map((s) => s.id).join(", ") || "nenhum"})`);
    return;
  }

  if (stale.length) {
    await markTurnsObsolete(debate.id, stale.map((s) => s.id));
    log("turnos", `marcados ${stale.length} turno(s) como obsolete (não existem mais no agrupamento)`);
  }
  if (!todo.length) return;
  rubricModel(); // falha cedo se faltar algo
  if (!process.env.OPENROUTER_API_KEY) throw new Error("OPENROUTER_API_KEY não definida");

  const limiter = pLimit(RUBRIC_CONCURRENCY);
  let ok = 0;
  let failed = 0;
  await Promise.all(
    todo.map((d) =>
      limiter(async () => {
        const t0 = Date.now();
        try {
          const ev = await evaluateAndSaveTurn(ctx, d, { allTurns: drafts, label: `turno ${clock(d.start_ms)} ${d.person}` });
          ok++;
          log("turnos", `${clock(d.start_ms)} ${d.person}: evasão ${ev!.quality.evasion}, ${ev!.quality.parts_answered}/${ev!.quality.question_parts.length} partes, ${ev!.proposals.length} proposta(s) (${Math.round((Date.now() - t0) / 1000)}s) [${ok + failed}/${todo.length}]`);
        } catch (e) {
          failed++;
          log("turnos", `${clock(d.start_ms)} ${d.person}: ERRO ${errMsg(e)}`);
          // um turno já avaliado (com --force) e igual ao agrupamento não perde a nota por falha de rede
          if (!upToDate(byStart.get(d.start_ms), d)) await saveTurn(debate.id, d, null, "error").catch(() => undefined);
        }
      }),
    ),
  );
  log("turnos", `${ok} avaliado(s), ${failed} com erro`);
  if (failed) process.exitCode = 1;
}

// ---------- revisões ----------

async function runReviews(ctx: RunCtx): Promise<void> {
  const { debate } = ctx;
  const { claims, plan, done, rows } = await loadReviewState(debate.id);
  const planIds = new Set(plan.map((p) => p.claim.id));
  const stale = rows.filter((r) => !planIds.has(r.claim_id));
  // duplicatas são sempre refeitas (copiar custa nada) e depois das originais; as demais só se faltam, estão velhas ou --force
  const dups = plan.filter((p) => p.kind === "duplicate");
  const needs = reviewsToDo(plan, done, force);
  const todo = needs.slice(0, limit);
  const todoIds = new Set(todo.map((p) => p.claim.id));
  const count = (ps: ReviewPlan[], k: string) => ps.filter((p) => p.kind === k).length;
  log(
    "revisões",
    `${plan.length} checagem(ns) revisável(is) (${count(plan, "model")} modelo, ${count(plan, "rule")} regra sem fonte, ${count(plan, "duplicate")} duplicata, ${count(plan, "editor")} do editor); ${rows.length} já gravada(s); ${needs.length} a fazer${todo.length < needs.length ? ` (${todo.length} nesta execução, por --limit)` : ""} + ${dups.length} duplicata(s) a copiar; ${stale.length} sem checagem revisável (mantida(s))`,
  );

  if (dry) {
    for (const p of [...todo, ...dups]) console.log(`#${String(p.claim.id).padEnd(4)} ${p.kind.padEnd(9)} v1=${p.claim.verdict}${p.root !== undefined ? ` (raiz #${p.root})` : ""} ${oneLine(p.claim.claim, 90)}`);
    return;
  }

  const save = async (id: number, r: ReviewData) => {
    await saveReview(debate.id, id, r);
    done.set(id, r);
  };
  const review = makeReviewer(ctx, claims);

  let ok = 0;
  let failed = 0;
  const limiter = pLimit(REVIEW_CONCURRENCY);
  const produced = new Set<number>(); // revisões gravadas nesta execução
  const direct = todo;
  if (direct.some((p) => p.kind === "model")) {
    reviewModel();
    if (!process.env.OPENROUTER_API_KEY) throw new Error("OPENROUTER_API_KEY não definida");
  }
  await Promise.all(
    direct.map((p) =>
      limiter(async () => {
        const c = p.claim;
        try {
          const r = await review(p);
          await save(c.id, r);
          produced.add(c.id);
          ok++;
          log("revisões", `#${c.id} (${p.kind}): ${c.verdict}${r.changed ? ` → ${r.verdict}` : " (igual)"} [${ok + failed}/${direct.length}]`);
        } catch (e) {
          failed++;
          log("revisões", `#${c.id}: ERRO ${errMsg(e)}`);
        }
      }),
    ),
  );

  // duplicatas: só depois das originais, e sempre a partir da original RAIZ (nunca de revisão antiga de elo do meio).
  // A raiz serve se acabou de ser revisada ou se não era para refazê-la nesta execução (já existia / ficou fora do --limit).
  for (const p of dups) {
    const root = p.root!;
    const r = duplicateReview(p, done);
    if (!r || (todoIds.has(root) && !produced.has(root))) {
      if (Number.isFinite(limit)) log("revisões", `#${p.claim.id}: duplicata de #${root}, ainda sem revisão (fora do --limit)`);
      else {
        failed++;
        log("revisões", `#${p.claim.id}: duplicata de #${root}, que não tem revisão (a revisão falhou)`);
      }
      continue;
    }
    try {
      await save(p.claim.id, r);
      ok++;
      log("revisões", `#${p.claim.id} (duplicata de #${root}): ${p.claim.verdict}${r.changed ? ` → ${r.verdict}` : " (igual)"}`);
    } catch (e) {
      failed++;
      log("revisões", `#${p.claim.id}: ERRO ${errMsg(e)}`);
    }
  }
  log("revisões", `${ok} feita(s), ${failed} com erro ou pendente(s)`);
  if (failed) process.exitCode = 1;
}

// ---------- resumo ----------

async function summary(ctx: RunCtx): Promise<void> {
  const { debate, candidates, maps, segments } = ctx;
  const turns = (await Q<{ person: string; question: string | null; quality: any; proposals: any[] }>("SELECT person, question, quality, proposals FROM turns WHERE debate_id = $1 AND status = 'done'", [debate.id])).rows;
  const nTurnsAll = Number((await Q<{ n: number }>("SELECT count(*)::int AS n FROM turns WHERE debate_id = $1 AND status <> 'obsolete'", [debate.id])).rows[0]!.n);
  const reviews = (await Q<{ claim_id: number; verdict: Verdict; changed: boolean; reason: string | null; v1_verdict: Verdict; claim: string; segment_id: number; duplicate_of: number | null }>(
    `SELECT r.claim_id, r.verdict, r.changed, r.reason, c.verdict AS v1_verdict, c.claim, c.segment_id, c.duplicate_of
       FROM claim_reviews r JOIN claims c ON c.id = r.claim_id WHERE r.debate_id = $1 ORDER BY r.claim_id`,
    [debate.id],
  )).rows;
  const segById = new Map(segments.map((s) => [s.id, s]));
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
  const f = (n: number, d = 1) => (Number.isFinite(n) ? n.toFixed(d) : "-");

  console.log(`\n===== Resumo: ${debate.slug} — ${turns.length} turno(s) avaliado(s) de ${nTurnsAll}; ${reviews.length} revisão(ões) =====`);
  for (const c of candidates) {
    const ts = turns.filter((t) => t.person === c.id && t.quality);
    const withQ = ts.filter((t) => t.quality.question_parts.length > 0);
    const partsTotal = withQ.reduce((a, t) => a + t.quality.question_parts.length, 0);
    const partsOk = withQ.reduce((a, t) => a + t.quality.parts_answered, 0);
    const props = ts.flatMap((t) => t.proposals);
    console.log(`\n${c.name}`);
    console.log(`  turnos: ${ts.length} (${withQ.length} com pergunta) | evasão média ${f(mean(ts.map((t) => t.quality.evasion)))} | partes respondidas ${partsTotal ? Math.round((100 * partsOk) / partsTotal) + "%" : "-"} (${partsOk}/${partsTotal})`);
    console.log(`  substância média ${f(mean(ts.map((t) => t.quality.substance)))} | clareza média ${f(mean(ts.map((t) => t.quality.clarity)))}`);
    console.log(`  propostas: ${props.length} | concretude média ${f(mean(props.map((p) => p.score)))} de 4`);
    const mine = reviews.filter((r) => {
      const s = segById.get(r.segment_id);
      return (s ? resolveSpeaker(s, maps) : null) === c.id;
    });
    const changed = mine.filter((r) => r.changed);
    console.log(`  checagens revisadas: ${mine.length} | mudaram de veredito: ${changed.length}`);
    for (const r of changed) console.log(`    #${r.claim_id} ${r.v1_verdict} → ${r.verdict}: ${oneLine(r.claim, 70)}${r.reason ? ` (${oneLine(r.reason, 100)})` : ""}`);
  }
  const orphans = reviews.filter((r) => r.changed && !candidates.some((c) => (segById.get(r.segment_id) ? resolveSpeaker(segById.get(r.segment_id)!, maps) : null) === c.id));
  if (orphans.length) console.log(`\nMudanças de checagens sem candidato identificado: ${orphans.map((r) => "#" + r.claim_id).join(", ")}`);
  // vereditos não são alterados aqui: só avisa para o revisor humano olhar
  const incoherent = findIncoherences(reviews.map((r) => ({ id: r.claim_id, segment_id: r.segment_id, claim: r.claim, duplicate_of: r.duplicate_of, verdict: r.verdict })));
  if (incoherent.length) {
    console.log(`\nAVISO: ${incoherent.length} par(es) de afirmações da mesma fala, iguais ou duplicadas, com vereditos diferentes:`);
    for (const [a, b] of incoherent) console.log(`  incoerência: #${a.id} × #${b.id} (${a.verdict} × ${b.verdict}): ${oneLine(a.claim, 80)}`);
  }
}

// ---------- principal ----------

async function main() {
  log("v2", `banco: ${describeTarget()}${dry ? " [--dry: nada será gravado]" : ""}`);
  const debate = await db.getDebateBySlug(slug!);
  if (!debate) throw new Error(`debate "${slug}" não encontrado`);

  if (publishOnly) {
    const on = args.publish;
    if (dry) log("v2", `[dry] v2_published seria ${on}`);
    else {
      await Q("UPDATE debates SET v2_published = $2 WHERE id = $1", [debate.id, on]);
      log("v2", `${debate.slug}: v2_published = ${on}`);
    }
    return;
  }

  const ctx = await loadRunCtx(debate);
  const { segments } = ctx;
  log("v2", `debate ${debate.slug} (id ${debate.id}): ${segments.length} fala(s); candidatos: ${debate.candidates.map((c) => c.id).join(", ")}${ctx.marks.length ? `; ${ctx.marks.length} marca(s) de pergunta` : ""}${ctx.formatHint ? "; com formato do debate" : ""}`);

  if (doTurns) await runTurns(ctx);
  if (doReviews) await runReviews(ctx);

  if (!dry) {
    await summary(ctx);
    if (publishFlag) {
      if (process.exitCode) log("v2", `houve erro nesta execução: NÃO alterei v2_published (rode de novo até terminar sem erros e então publique)`);
      else {
        const on = args.publish;
        await Q("UPDATE debates SET v2_published = $2 WHERE id = $1", [debate.id, on]);
        log("v2", `${debate.slug}: v2_published = ${on}`);
      }
    }
  }
}

try {
  await main();
} catch (e) {
  console.error(`ERRO: ${errMsg(e)}`);
  process.exitCode = 1;
} finally {
  await db.closePool().catch(() => undefined);
}
