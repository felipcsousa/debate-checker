/**
 * Dados FICTÍCIOS para ver o backoffice da redação sem worker nem chaves.
 * Uso: DATABASE_URL=postgres://felipesousa@127.0.0.1:5432/debate_local pnpm --filter web exec tsx scripts/seed-redacao-demo.ts
 *
 * Não lê o .env da raiz (lá o DATABASE_URL é o de produção). Recusa qualquer banco que não se chame debate_local,
 * mesmo em localhost (uma porta local pode ser um túnel para produção). Apaga e recria só as pessoas "demo-*"
 * e as checagens ligadas a elas.
 */
import pg from "pg";

const url = process.env.DATABASE_URL ?? "";
if (!/^postgres(ql)?:\/\/[^/]*\/debate_local(\?.*)?$/.test(url)) {
  console.error("Recusado: defina DATABASE_URL apontando para o banco debate_local.");
  process.exit(1);
}
const pool = new pg.Pool({ connectionString: url });
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

async function main() {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`DELETE FROM fact_checks WHERE person_id LIKE 'demo-%'`);
    await c.query(`DELETE FROM people WHERE id LIKE 'demo-%'`);

    await c.query(
      `INSERT INTO people (id, name, party, role, color) VALUES
        ('demo-maria', 'Maria Exemplo', 'PEX', 'Candidata a presidente', '#2b6cb0'),
        ('demo-joao', 'João Modelo', 'PMD', 'Candidato a presidente', '#b45309')`,
    );
    const acc = await c.query<{ id: number; handle: string }>(
      `INSERT INTO social_accounts (person_id, platform, handle, url, mode, followers, last_polled_at, last_error) VALUES
        ('demo-maria', 'bluesky', 'maria.exemplo.bsky.social', 'https://bsky.app/profile/maria.exemplo.bsky.social', 'auto', 120000, now() - interval '2 minutes', NULL),
        ('demo-maria', 'x', 'mariaexemplo', 'https://x.com/mariaexemplo', 'manual', 900000, NULL, NULL),
        ('demo-joao', 'youtube', 'UCdemojoao000000000000', NULL, 'auto', 540000, now() - interval '9 minutes', 'HTTP 429 do YouTube; nova tentativa em 5 min')
       RETURNING id, handle`,
    );
    const acct = (h: string) => acc.rows.find((r) => r.handle === h)!.id;

    const post = async (p: { acct: number; person: string; platform: string; ext: string; url: string; min: number; text: string; transcript?: string; metrics: object; status?: string; error?: string; deleted?: boolean }) =>
      (
        await c.query<{ id: number }>(
          `INSERT INTO social_posts (account_id, person_id, platform, external_id, url, posted_at, text, transcript, metrics, archive_url, source, status, error, deleted_at, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,'collector',$11,$12,$13,$6) RETURNING id`,
          [p.acct, p.person, p.platform, p.ext, p.url, ago(p.min), p.text, p.transcript ?? null, JSON.stringify(p.metrics), `https://web.archive.org/web/2026/${p.url}`, p.status ?? "done", p.error ?? null, p.deleted ? ago(p.min - 5) : null],
        )
      ).rows[0].id;

    const p1 = await post({
      acct: acct("maria.exemplo.bsky.social"), person: "demo-maria", platform: "bluesky", ext: "demo/1", url: "https://bsky.app/profile/maria.exemplo.bsky.social/post/demo1", min: 14,
      text: "Nosso governo reduziu o desemprego para 3% e a inflação nunca foi tão baixa na história do país. Os números não mentem. Vamos continuar!",
      metrics: { likes: 8200, shares: 2100, comments: 640, views: 310000 },
    });
    const p2 = await post({
      acct: acct("mariaexemplo"), person: "demo-maria", platform: "x", ext: "demo/2", url: "https://x.com/mariaexemplo/status/1900000000000000001", min: 190,
      text: "Reduzimos o desemprego para 3%. Quem diz o contrário está mentindo.", metrics: { likes: 3100, shares: 900, views: 120000 }, deleted: true,
    });
    const p3 = await post({
      acct: acct("UCdemojoao000000000000"), person: "demo-joao", platform: "youtube", ext: "demoYT00001", url: "https://www.youtube.com/watch?v=demoYT00001", min: 600,
      text: "Entrevista completa: economia, segurança e saúde",
      transcript: "…e eu garanto que o investimento em saúde dobrou nos últimos quatro anos, passou de 4% para 8% do orçamento federal. Isso está nos dados do Tesouro. Na segurança, vamos construir 500 presídios federais em um ano…",
      metrics: { views: 48000, likes: 2900, comments: 310 },
    });
    await post({
      acct: acct("UCdemojoao000000000000"), person: "demo-joao", platform: "youtube", ext: "demoYT00002", url: "https://www.youtube.com/watch?v=demoYT00002", min: 30,
      text: "", metrics: {}, status: "error", error: "Transcrição falhou: áudio indisponível (vídeo privado?)",
    });

    interface FC {
      claim: string; person: string; topic: string; status: string; priority: number; cw: number; harm: string; ai?: { verdict: string; conf: number; explanation: string; parts?: object[]; sources?: object[] } | null;
      assignee?: string; reviewer?: string; verdict?: string; headline?: string; explanation?: string; sources?: object[]; discard?: string; published?: boolean; slug?: string; created: number;
      occ: { post?: number; quote: string; min: number }[];
    }
    const checks: FC[] = [
      {
        claim: "O desemprego no Brasil está em 3%.", person: "demo-maria", topic: "Economia", status: "triage", priority: 84, cw: 9.1, harm: "alto", created: 12,
        ai: {
          verdict: "falso", conf: 0.86, explanation: "A taxa de desocupação medida pelo IBGE (PNAD Contínua) ficou em 6,8% no último trimestre, mais que o dobro do que a candidata afirma.",
          parts: [{ fact: "A taxa de desocupação é de 3%", verdict: "falso" }, { fact: "A taxa caiu no último ano", verdict: "verdadeiro" }],
          sources: [{ title: "IBGE, PNAD Contínua", url: "https://www.ibge.gov.br/estatisticas/sociais/trabalho.html" }],
        },
        occ: [{ post: p1, quote: "reduziu o desemprego para 3%", min: 14 }, { post: p2, quote: "Reduzimos o desemprego para 3%", min: 190 }],
      },
      {
        claim: "A inflação nunca foi tão baixa na história do país.", person: "demo-maria", topic: "Economia", status: "triage", priority: 41, cw: 6.5, harm: "medio", created: 11, ai: null,
        occ: [{ post: p1, quote: "a inflação nunca foi tão baixa na história do país", min: 14 }],
      },
      {
        claim: "O investimento federal em saúde dobrou em quatro anos, de 4% para 8% do orçamento.", person: "demo-joao", topic: "Saúde", status: "checking", priority: 66, cw: 8.2, harm: "medio", created: 500, assignee: "Ana",
        ai: { verdict: "impreciso", conf: 0.62, explanation: "A despesa com saúde cresceu, mas a participação no orçamento passou de 4,3% para 5,1%, não 8%." },
        verdict: "impreciso", headline: "Gasto com saúde subiu, mas não dobrou", explanation: "Rascunho: a participação passou de 4,3% para 5,1%.",
        occ: [{ post: p3, quote: "o investimento em saúde dobrou nos últimos quatro anos", min: 600 }],
      },
      {
        claim: "Vamos construir 500 presídios federais em um ano.", person: "demo-joao", topic: "Segurança", status: "review", priority: 58, cw: 5.9, harm: "baixo", created: 700, assignee: "Ana",
        ai: { verdict: "sem_dados", conf: 0.4, explanation: "É uma promessa, não um fato verificável." },
        verdict: "enganoso", headline: "Promessa de 500 presídios em um ano não tem base no orçamento", explanation: "O sistema federal tem 5 presídios. Construir 500 em um ano custaria cerca de R$ 150 bilhões, mais que todo o orçamento anual de segurança.",
        sources: [{ title: "Depen, relatório anual", url: "https://www.gov.br/senappen/pt-br" }],
        occ: [{ post: p3, quote: "vamos construir 500 presídios federais em um ano", min: 600 }],
      },
      {
        claim: "A taxa de homicídios caiu 50% em dois anos.", person: "demo-maria", topic: "Segurança", status: "published", priority: 72, cw: 8.8, harm: "alto", created: 3000, assignee: "Ana", reviewer: "Beto",
        ai: { verdict: "falso", conf: 0.9, explanation: "A queda foi de 11%." },
        verdict: "falso", headline: "Homicídios caíram 11%, não 50%", explanation: "Segundo o Fórum Brasileiro de Segurança Pública, a taxa caiu 11% no período.",
        sources: [{ title: "Anuário FBSP", url: "https://forumseguranca.org.br/anuario-brasileiro-de-seguranca-publica/" }], published: true, slug: "homicidios-cairam-11-nao-50",
        occ: [{ quote: "a taxa de homicídios caiu 50% em dois anos", min: 3000 }],
      },
      {
        claim: "Bom dia, Brasil! Vamos juntos.", person: "demo-maria", topic: "", status: "discarded", priority: 3, cw: 0.5, harm: "baixo", created: 800, ai: null, discard: "Saudação, sem afirmação verificável.",
        occ: [],
      },
    ];

    for (const f of checks) {
      const r = await c.query<{ id: number }>(
        `INSERT INTO fact_checks (claim, person_id, topic, status, priority, checkworthiness, harm, ai_status, ai_verdict, ai_explanation, ai_sources, ai_confidence, ai_parts,
            verdict, headline, explanation, sources, assignee, reviewer, discard_reason, published_at, slug, created_at)
         VALUES ($1,$2,NULLIF($3,''),$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13::jsonb,$14,$15,$16,$17::jsonb,$18,$19,$20,$21,$22,$23) RETURNING id`,
        [
          f.claim, f.person, f.topic, f.status, f.priority, f.cw, f.harm, f.ai ? "done" : "pending", f.ai?.verdict ?? null, f.ai?.explanation ?? null,
          JSON.stringify(f.ai?.sources ?? []), f.ai?.conf ?? null, JSON.stringify(f.ai?.parts ?? []), f.verdict ?? null, f.headline ?? null, f.explanation ?? null,
          JSON.stringify(f.sources ?? []), f.assignee ?? null, f.reviewer ?? null, f.discard ?? null, f.published ? ago(f.created - 60) : null, f.slug ?? null, ago(f.created),
        ],
      );
      const id = r.rows[0].id;
      await c.query(`INSERT INTO fact_check_events (fact_check_id, actor, kind, note, created_at) VALUES ($1,'ia','created','Afirmação extraída do post.', $2)`, [id, ago(f.created)]);
      if (f.ai) await c.query(`INSERT INTO fact_check_events (fact_check_id, actor, kind, note, created_at) VALUES ($1,'ia','ai_checked','Primeira checagem da IA.', $2)`, [id, ago(f.created - 1)]);
      for (const [i, o] of f.occ.entries()) {
        await c.query(`INSERT INTO claim_occurrences (fact_check_id, person_id, post_id, quote, said_at, match_score) VALUES ($1,$2,$3,$4,$5,$6)`, [id, f.person, o.post ?? null, o.quote, ago(o.min), i === 0 ? 1 : 0.93]);
      }
    }
    await c.query("COMMIT");
    console.log("Semeado: 2 pessoas, 3 contas, 4 posts e 6 checagens (triagem x2, checando, revisão, publicada, descartada).");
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
