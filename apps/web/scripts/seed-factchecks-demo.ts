/**
 * Semeia checagens PUBLICADAS de demonstração (dados FICTÍCIOS) para ver /checagens, /checagens/[slug],
 * /candidatos/[id] e a seção da home sem a redação nem o worker.
 *   Semear:  DATABASE_URL=postgres://...local... pnpm --filter web exec tsx scripts/seed-factchecks-demo.ts
 *   Limpar:  o mesmo comando com --clean
 *
 * Tudo usa o prefixo "demo-pub-" (ids e slugs); o script só apaga o que tem esse prefixo. Inclui de propósito
 * dados internos com o marcador SEGREDO-* (ai_*, assignee, reviewer, notas) e checagens NÃO publicadas, para
 * conferir que nada disso aparece nas páginas públicas.
 *
 * Segurança: não lê o .env da raiz e só roda com DATABASE_URL explícito terminando em /debate_local.
 */
import pg from "pg";

// Não lê o .env da raiz (lá o DATABASE_URL é o de produção). Exige um DATABASE_URL explícito para o banco
// debate_local, mesmo em localhost (uma porta local pode ser um túnel para produção).
const DATABASE_URL = process.env.DATABASE_URL ?? "";
if (!/^postgres(ql)?:\/\/[^/]*\/debate_local(\?.*)?$/.test(DATABASE_URL)) {
  console.error("Recusado: defina DATABASE_URL apontando para o banco debate_local.");
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: DATABASE_URL });

async function clean(c: pg.PoolClient) {
  await c.query(`DELETE FROM fact_checks WHERE slug LIKE 'demo-pub-%' OR claim LIKE '[demo-pub]%'`); // cascata: ocorrências e eventos
  await c.query(`DELETE FROM debates WHERE slug LIKE 'demo-pub-%'`); // cascata: segmentos e claims
  await c.query(`DELETE FROM social_posts WHERE external_id LIKE 'demo-pub-%'`);
  await c.query(`DELETE FROM people WHERE id LIKE 'demo-pub-%'`);
}

async function main() {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await clean(c);
    if (process.argv.includes("--clean")) {
      await c.query("COMMIT");
      console.log("Dados demo-pub-* removidos.");
      return;
    }

    await c.query(
      `INSERT INTO people (id, name, party, role, color, photo_url) VALUES
         ('demo-pub-ana',   'Ana Exemplo',   'DEMO 11', 'Candidata a presidente', '#2b6cb0', NULL),
         ('demo-pub-bruno', 'Bruno Modelo',  'DEMO 22', 'Candidato a presidente', '#c05621', '/candidates/lula.jpg')`,
    );

    const post = async (platform: string, ext: string, personId: string, url: string, archive: string | null, deleted: boolean, daysAgo: number) => {
      const r = await c.query(
        `INSERT INTO social_posts (person_id, platform, external_id, url, posted_at, text, transcript, archive_url, deleted_at, source, submitted_by, status, metrics)
         VALUES ($1, $2, $3, $4, now() - ($5 || ' days')::interval, 'SEGREDO-TEXTO-DO-POST', 'SEGREDO-TRANSCRICAO', $6, $7, 'editor', 'SEGREDO-ENVIADO-POR', 'done', '{"views": 123456}')
         RETURNING id`,
        [personId, platform, ext, url, String(daysAgo), archive, deleted ? new Date().toISOString() : null],
      );
      return r.rows[0].id as number;
    };
    const p1 = await post("x", "demo-pub-1", "demo-pub-ana", "https://x.com/anaexemplo/status/1001", "https://web.archive.org/web/2026/https://x.com/anaexemplo/status/1001", false, 5);
    const p2 = await post("bluesky", "demo-pub-2", "demo-pub-ana", "https://bsky.app/profile/anaexemplo/post/2002", "https://web.archive.org/web/2026/https://bsky.app/profile/anaexemplo/post/2002", true, 3);
    const p3 = await post("youtube", "demo-pub-3", "demo-pub-ana", "https://www.youtube.com/watch?v=dQw4w9WgXcQ", null, false, 1);
    const p4 = await post("telegram", "demo-pub-4", "demo-pub-bruno", "https://t.me/brunomodelo/77", "https://web.archive.org/web/2026/https://t.me/brunomodelo/77", false, 2);
    const p5 = await post("x", "demo-pub-5", "demo-pub-bruno", "https://x.com/brunomodelo/status/5005", null, true, 4);

    // Debate de demonstração (escondido da home pelo prefixo) com uma fala checada, para a ocorrência "debate".
    const d = await c.query(
      `INSERT INTO debates (slug, title, candidates, status) VALUES ('demo-pub-debate', 'Debate Demo — Ana × Bruno', '[]', 'ended') RETURNING id`,
    );
    const seg = await c.query(
      `INSERT INTO segments (debate_id, start_ms, end_ms, text) VALUES ($1, 0, 30000, 'Ana: o desemprego caiu pela metade.') RETURNING id`,
      [d.rows[0].id],
    );
    const cl = await c.query(
      `INSERT INTO claims (debate_id, segment_id, start_ms, quote, claim, status) VALUES ($1, $2, 1000, 'O desemprego caiu pela metade em quatro anos.', 'Desemprego caiu pela metade', 'done') RETURNING id`,
      [d.rows[0].id, seg.rows[0].id],
    );

    const fc = async (o: {
      slug: string | null;
      claim: string;
      person: string;
      topic: string | null;
      status: string;
      verdict: string | null;
      headline: string | null;
      explanation: string | null;
      sources: unknown[];
      publishedDaysAgo: number | null;
    }) => {
      const r = await c.query(
        `INSERT INTO fact_checks (slug, claim, person_id, topic, status, priority, checkworthiness, harm, ai_status, ai_verdict, ai_explanation, ai_sources, ai_confidence,
                                  verdict, headline, explanation, sources, assignee, reviewer, discard_reason, published_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, 87.5, 9.1, 'alto', 'done', 'falso', 'SEGREDO-EXPLICACAO-IA', '[{"title":"SEGREDO-FONTE-IA","url":"https://segredo.example/ia"}]', 0.42,
                 $6, $7, $8, $9, 'SEGREDO-ASSIGNEE', 'SEGREDO-REVIEWER', 'SEGREDO-MOTIVO', $10, now())
         RETURNING id`,
        [
          o.slug, o.claim, o.person, o.topic, o.status, o.verdict, o.headline, o.explanation, JSON.stringify(o.sources),
          o.publishedDaysAgo == null ? null : new Date(Date.now() - o.publishedDaysAgo * 86_400_000).toISOString(),
        ],
      );
      return r.rows[0].id as number;
    };
    const occ = (fcId: number, person: string, postId: number | null, claimId: number | null, quote: string, daysAgo: number) =>
      c.query(
        `INSERT INTO claim_occurrences (fact_check_id, person_id, post_id, debate_claim_id, quote, said_at, match_score)
         VALUES ($1, $2, $3, $4, $5, now() - ($6 || ' days')::interval, 1)`,
        [fcId, person, postId, claimId, quote, String(daysAgo)],
      );
    const ev = (fcId: number, kind: string, note: string, pub: boolean) =>
      c.query(`INSERT INTO fact_check_events (fact_check_id, actor, kind, note, public, diff) VALUES ($1, 'SEGREDO-ATOR', $2, $3, $4, '{"verdict":["falso","impreciso"]}')`, [fcId, kind, note, pub]);

    // 1. Impreciso, três ocorrências (uma em post apagado) + a fala do debate, com uma correção pública.
    const a = await fc({
      slug: "demo-pub-desemprego",
      claim: "O desemprego caiu pela metade em quatro anos.",
      person: "demo-pub-ana",
      topic: "Economia",
      status: "published",
      verdict: "impreciso",
      headline: "A taxa de desemprego caiu, mas não pela metade",
      explanation:
        "A série oficial mostra queda no período citado, porém menor do que a afirmada. A comparação usa o pico da série, o que exagera o efeito.\n\nO restante da afirmação, de que a renda voltou a crescer, é verdadeiro, mas não foi o que se checou aqui.",
      sources: [
        { title: "IBGE: PNAD Contínua, série histórica", url: "https://www.ibge.gov.br/estatisticas/sociais/trabalho.html" },
        { title: "Boletim do mercado de trabalho", url: "https://www.ipea.gov.br/" },
        { title: "malicioso", url: "javascript:alert(1)" },
      ],
      publishedDaysAgo: 2,
    });
    await occ(a, "demo-pub-ana", p1, null, "Nós zeramos metade do desemprego em quatro anos!", 5);
    await occ(a, "demo-pub-ana", p2, null, "O desemprego caiu pela metade, é só olhar os números.", 3);
    await occ(a, "demo-pub-ana", p3, null, "Caiu pela metade, gente. Pela metade.", 1);
    await occ(a, "demo-pub-ana", null, cl.rows[0].id, "O desemprego caiu pela metade em quatro anos.", 6);
    await ev(a, "published", "SEGREDO-NOTA-PUBLICACAO", false);
    await ev(a, "note", "SEGREDO-NOTA-INTERNA", false);
    await ev(a, "corrected", "O texto original citava o ano errado do pico da série; corrigido para 2020.", true);
    await ev(a, "edited", "SEGREDO-EDICAO-PUBLICA-DE-OUTRO-TIPO", true);

    // 2. Falso, duas ocorrências (uma em post apagado sem arquivo).
    const b = await fc({
      slug: "demo-pub-vacinas",
      claim: "A vacina X foi retirada do mercado por causar efeitos graves.",
      person: "demo-pub-bruno",
      topic: "Saúde",
      status: "published",
      verdict: "falso",
      headline: "Vacina X não foi retirada do mercado",
      explanation: "A Anvisa mantém o registro da vacina X, e nenhuma autoridade sanitária determinou a retirada.",
      sources: [{ title: "Anvisa: situação do registro", url: "https://www.gov.br/anvisa/pt-br" }],
      publishedDaysAgo: 1,
    });
    await occ(b, "demo-pub-bruno", p4, null, "Tiraram a vacina X do mercado porque ela mata.", 2);
    await occ(b, "demo-pub-bruno", p5, null, "A vacina X foi proibida, não tomem!", 4);

    // 3. Enganoso, sem ocorrências em redes (só tema), publicado há mais tempo.
    const e = await fc({
      slug: "demo-pub-obras",
      claim: "Entregamos mais obras que qualquer governo.",
      person: "demo-pub-ana",
      topic: "Infraestrutura",
      status: "published",
      verdict: "enganoso",
      headline: "Contagem de obras mistura projetos entregues e iniciados",
      explanation: "O número citado soma obras iniciadas e concluídas. Só as concluídas, o total é menor que o de dois governos anteriores.",
      sources: [{ title: "Painel de obras", url: "https://www.gov.br/" }],
      publishedDaysAgo: 9,
    });
    await occ(e, "demo-pub-ana", p3, null, "Nenhum governo entregou tantas obras.", 9);

    // Não publicadas: não podem aparecer em lugar nenhum.
    await fc({ slug: "demo-pub-rascunho", claim: "[demo-pub] rascunho em revisão", person: "demo-pub-ana", topic: "Economia", status: "review", verdict: "falso", headline: "RASCUNHO-NAO-PUBLICO", explanation: "x", sources: [], publishedDaysAgo: null });
    await fc({ slug: null, claim: "[demo-pub] descartada", person: "demo-pub-bruno", topic: "Saúde", status: "discarded", verdict: null, headline: null, explanation: null, sources: [], publishedDaysAgo: null });
    // Estado inconsistente: status publicado, mas sem veredito. Também não aparece.
    await fc({ slug: "demo-pub-sem-veredito", claim: "[demo-pub] publicada sem veredito", person: "demo-pub-ana", topic: null, status: "published", verdict: null, headline: null, explanation: null, sources: [], publishedDaysAgo: 1 });

    await c.query("COMMIT");
    console.log("Checagens demo-pub-* semeadas: demo-pub-desemprego, demo-pub-vacinas, demo-pub-obras (+ não publicadas).");
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
