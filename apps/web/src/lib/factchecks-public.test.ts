import assert from "node:assert/strict";
import { test } from "node:test";
import { VERDICTS, VERDICT_LABEL, type PublicFactCheck } from "@debate/shared";
import {
  RATING_BEST,
  RATING_WORST,
  FACTCHECK_SLUG_RE,
  TtlCache,
  VERDICT_RATING,
  buildClaimReviewJsonLd,
  filtersQuery,
  jsonLdString,
  lastPublicUpdate,
  parseCursor,
  occurrenceUrl,
  parseListFilters,
  parseSources,
  ratingValue,
  safeHttpUrl,
  wasUpdated,
} from "./factchecks-public";

const BASE = "https://www.debates.cc";

function sample(over: Partial<PublicFactCheck> = {}): PublicFactCheck {
  return {
    id: 7,
    slug: "demo-pub-desemprego",
    claim: "O desemprego caiu pela metade em quatro anos.",
    person: { id: "lula", name: "Lula", party: "PT 13", color: "#e5383b", photo_url: null },
    topic: "Economia",
    verdict: "impreciso",
    headline: "A taxa caiu, mas não pela metade",
    explanation: "A série oficial mostra uma queda menor.",
    sources: [{ title: "IBGE", url: "https://www.ibge.gov.br/pnad" }],
    published_at: "2026-10-18T15:00:00.000Z",
    updated_at: "2026-10-18T15:00:00.000Z",
    occurrences: [
      { quote: "O desemprego caiu pela metade", said_at: "2026-10-17T22:00:00.000Z", platform: "x", url: "https://x.com/lula/status/2", archive_url: "https://web.archive.org/web/2/x", deleted: false },
      { quote: "caiu pela metade, gente", said_at: "2026-10-16T12:00:00.000Z", platform: "youtube", url: "https://youtube.com/watch?v=abc", archive_url: null, deleted: false },
    ],
    corrections: [],
    ...over,
  };
}

test("ratingValue: cobre todos os vereditos, de 1 a 5, e respeita a ordem de veracidade", () => {
  assert.deepEqual(Object.keys(VERDICT_RATING).sort(), [...VERDICTS].sort());
  for (const v of VERDICTS) {
    const n = ratingValue(v);
    assert.ok(Number.isInteger(n) && n >= RATING_WORST && n <= RATING_BEST, `${v} fora da escala`);
  }
  assert.equal(ratingValue("falso"), 1);
  assert.equal(ratingValue("verdadeiro"), 5);
  assert.ok(ratingValue("falso") < ratingValue("enganoso"));
  assert.ok(ratingValue("enganoso") < ratingValue("impreciso"));
  assert.ok(ratingValue("impreciso") < ratingValue("verdadeiro"));
  assert.equal(new Set(VERDICTS.map(ratingValue)).size, VERDICTS.length, "dois vereditos com a mesma nota");
});

test("ClaimReview: estrutura exigida (itemReviewed Claim com appearance e firstAppearance)", () => {
  const ld = buildClaimReviewJsonLd(sample(), BASE) as any;
  assert.equal(ld["@context"], "https://schema.org");
  assert.equal(ld["@type"], "ClaimReview");
  assert.equal(ld.url, `${BASE}/checagens/demo-pub-desemprego`);
  assert.equal(ld.claimReviewed, "O desemprego caiu pela metade em quatro anos.");
  assert.equal(ld.datePublished, "2026-10-18T15:00:00.000Z");
  assert.equal(ld.dateModified, undefined, "sem atualização, sem dateModified");
  assert.deepEqual(ld.author, { "@type": "Organization", name: "Checagem ao vivo", url: BASE });
  assert.deepEqual(ld.reviewRating, {
    "@type": "Rating",
    ratingValue: 4,
    bestRating: 5,
    worstRating: 1,
    alternateName: "Impreciso",
  });
  const claim = ld.itemReviewed;
  assert.equal(claim["@type"], "Claim");
  assert.equal(claim.author["@type"], "Person");
  assert.equal(claim.author.name, "Lula");
  assert.equal(claim.appearance.length, 2);
  for (const a of claim.appearance) {
    assert.equal(a["@type"], "CreativeWork");
    assert.match(a.url, /^https:\/\//);
  }
  // a aparição mais antiga (a de 16/10) é a primeira, mesmo estando em segundo lugar na lista
  assert.equal(claim.firstAppearance.url, "https://youtube.com/watch?v=abc");
  assert.equal(claim.datePublished, "2026-10-16T12:00:00.000Z");
  assert.deepEqual(ld.citation, [{ "@type": "CreativeWork", name: "IBGE", url: "https://www.ibge.gov.br/pnad" }]);
  // serializa e volta sem perder nada
  assert.deepEqual(JSON.parse(jsonLdString(ld)), JSON.parse(JSON.stringify(ld)));
});

test("ClaimReview: alternateName é o rótulo do veredito para todos os vereditos", () => {
  for (const v of VERDICTS) {
    const ld = buildClaimReviewJsonLd(sample({ verdict: v }), BASE) as any;
    assert.equal(ld.reviewRating.alternateName, VERDICT_LABEL[v]);
    assert.equal(ld.reviewRating.ratingValue, VERDICT_RATING[v]);
  }
});

test("ClaimReview: dateModified só quando a checagem foi atualizada depois de publicada", () => {
  const ld = buildClaimReviewJsonLd(sample({ updated_at: "2026-10-19T09:00:00.000Z" }), BASE) as any;
  assert.equal(ld.dateModified, "2026-10-19T09:00:00.000Z");
});

test("ClaimReview: sem pessoa não há author no Claim; sem URLs não há appearance", () => {
  const ld = buildClaimReviewJsonLd(
    sample({
      person: null,
      occurrences: [{ quote: "x", said_at: null, platform: "site", url: null, archive_url: null, deleted: false }],
    }),
    BASE,
  ) as any;
  assert.equal(ld.itemReviewed["@type"], "Claim");
  assert.equal(ld.itemReviewed.author, undefined);
  assert.equal(ld.itemReviewed.appearance, undefined);
  assert.equal(ld.itemReviewed.firstAppearance, undefined);
});

test("occurrenceUrl: apagado usa a cópia arquivada; debate aponta para /d/<slug>; esquemas perigosos são descartados", () => {
  const base = { quote: "q", said_at: null, archive_url: "https://web.archive.org/web/1/y", deleted: true } as const;
  assert.equal(occurrenceUrl({ ...base, platform: "x", url: "https://x.com/a/1" }, BASE), "https://web.archive.org/web/1/y");
  assert.equal(occurrenceUrl({ ...base, platform: "x", url: "https://x.com/a/1", archive_url: null }, BASE), "https://x.com/a/1");
  assert.equal(
    occurrenceUrl({ quote: "q", said_at: null, platform: "debate", url: null, archive_url: null, deleted: false, debate_slug: "band-2026" }, BASE),
    `${BASE}/d/band-2026`,
  );
  assert.equal(occurrenceUrl({ quote: "q", said_at: null, platform: "x", url: "javascript:alert(1)", archive_url: null, deleted: false }, BASE), null);
});

test("jsonLdString: nada fecha a tag <script> nem quebra o script", () => {
  const s = jsonLdString({ a: "</script><script>alert(1)</script> &    " });
  assert.ok(!s.includes("<"));
  assert.ok(!s.includes(">"));
  assert.ok(!s.includes(" ") && !s.includes(" "));
  assert.equal(JSON.parse(s).a, "</script><script>alert(1)</script> &    ");
});

test("safeHttpUrl e parseSources só aceitam http(s)", () => {
  assert.equal(safeHttpUrl("https://exemplo.com/a?b=1"), "https://exemplo.com/a?b=1");
  assert.equal(safeHttpUrl("javascript:alert(1)"), null);
  assert.equal(safeHttpUrl("data:text/html,x"), null);
  assert.equal(safeHttpUrl("//exemplo.com"), null);
  assert.equal(safeHttpUrl(42), null);
  assert.deepEqual(
    parseSources([
      { title: " IBGE ", url: "https://ibge.gov.br/x" },
      { title: "ruim", url: "javascript:x" },
      { url: "https://www.tse.jus.br/a" },
      null,
      "lixo",
    ]),
    [
      { title: "IBGE", url: "https://ibge.gov.br/x" },
      { title: "tse.jus.br", url: "https://www.tse.jus.br/a" },
    ],
  );
  assert.deepEqual(parseSources("não é lista"), []);
});

test("parseListFilters ignora valores inválidos e filtersQuery remonta a URL", () => {
  const ok = parseListFilters({
    pessoa: "flavio-bolsonaro",
    veredito: "falso",
    plataforma: "bluesky",
    tema: "Economia",
    depois: "2026-10-18T15:00:00.123456Z~42",
  });
  assert.deepEqual(ok, { pessoa: "flavio-bolsonaro", veredito: "falso", plataforma: "bluesky", tema: "Economia", depois: "2026-10-18T15:00:00.123456Z~42" });
  assert.equal(filtersQuery(ok), "?pessoa=flavio-bolsonaro&veredito=falso&plataforma=bluesky&tema=Economia");
  assert.equal(filtersQuery({ veredito: "falso" }, "2026-10-18T15:00:00.123456Z~42"), "?veredito=falso&depois=2026-10-18T15%3A00%3A00.123456Z%7E42");
  assert.equal(parseListFilters({ plataforma: "debate" }).plataforma, "debate");
  assert.deepEqual(
    parseListFilters({ pessoa: "x'; DROP TABLE people;--", veredito: "talvez", plataforma: "orkut", tema: "x".repeat(200), depois: "ontem" }),
    {},
  );
  assert.equal(parseListFilters({ veredito: ["falso", "verdadeiro"] }).veredito, "falso");
  assert.equal(filtersQuery({}), "");
});

test("TtlCache: coalesce chamadas simultâneas e não guarda erros", async () => {
  const cache = new TtlCache<number>(1000, 10);
  let calls = 0;
  const compute = async () => ++calls;
  const [a, b] = await Promise.all([cache.get("k", compute), cache.get("k", compute)]);
  assert.equal(a, 1);
  assert.equal(b, 1);
  assert.equal(await cache.get("k", compute), 1);
  assert.equal(calls, 1);

  await assert.rejects(cache.get("e", async () => Promise.reject(new Error("falhou"))));
  assert.equal(await cache.get("e", async () => 99), 99);
});

test("lastPublicUpdate: publicação ou a correção pública mais recente, nunca o updated_at interno", () => {
  const pub = "2026-10-18T15:00:00.000Z";
  assert.equal(lastPublicUpdate(pub, []), pub);
  assert.equal(
    lastPublicUpdate(pub, [{ created_at: "2026-10-19T10:00:00.000Z" }, { created_at: "2026-10-18T20:00:00.000Z" }]),
    "2026-10-19T10:00:00.000Z",
  );
  // correção anterior à publicação (dado estranho) não faz a data recuar
  assert.equal(lastPublicUpdate(pub, [{ created_at: "2026-10-17T00:00:00.000Z" }]), pub);
});

test("data de atualização: sem correção pública não há dateModified nem 'atualizada'; com correção, ambos usam a data dela", () => {
  const base = sample();
  assert.equal(wasUpdated(base), false);
  assert.equal((buildClaimReviewJsonLd(base, BASE) as any).dateModified, undefined);
  const upd = sample({ updated_at: lastPublicUpdate(base.published_at, [{ created_at: "2026-10-20T08:00:00.000Z" }]) });
  assert.equal(wasUpdated(upd), true);
  assert.equal((buildClaimReviewJsonLd(upd, BASE) as any).dateModified, "2026-10-20T08:00:00.000Z");
});

test("parseCursor: exige data real e id que cabe em int4", () => {
  const ok = "2026-10-18T15:00:00.123456Z";
  assert.deepEqual(parseCursor(`${ok}~42`), { ts: ok, id: 42 });
  assert.deepEqual(parseCursor(`${ok}~2147483647`), { ts: ok, id: 2147483647 });
  assert.equal(parseCursor(`${ok}~2147483648`), null);
  assert.equal(parseCursor(`${ok}~9999999999`), null);
  assert.equal(parseCursor(`${ok}~0`), null);
  assert.equal(parseCursor("2026-13-45T25:61:61.123456Z~1"), null);
  assert.equal(parseCursor("lixo"), null);
  assert.equal(parseCursor(`${ok}~1; DROP TABLE x`), null);
});

test("parseListFilters descarta cursor que estouraria o cast (nunca vira 500)", () => {
  assert.equal(parseListFilters({ depois: "2026-10-18T15:00:00.123456Z~2147483648" }).depois, undefined);
  assert.equal(parseListFilters({ depois: "2026-13-45T25:61:61.123456Z~1" }).depois, undefined);
  assert.equal(parseListFilters({ depois: "2026-10-18T15:00:00.123456Z~7" }).depois, "2026-10-18T15:00:00.123456Z~7");
});

test("FACTCHECK_SLUG_RE aceita slugs longos do backoffice (até 80) e recusa lixo", () => {
  assert.ok(FACTCHECK_SLUG_RE.test("a".repeat(61)));
  assert.ok(FACTCHECK_SLUG_RE.test("a".repeat(80)));
  assert.ok(!FACTCHECK_SLUG_RE.test("a".repeat(81)));
  assert.ok(FACTCHECK_SLUG_RE.test("desemprego-caiu-pela-metade-2026-10-18"));
  assert.ok(!FACTCHECK_SLUG_RE.test("Maiuscula"));
  assert.ok(!FACTCHECK_SLUG_RE.test("-comeca-com-hifen"));
  assert.ok(!FACTCHECK_SLUG_RE.test("a/../b"));
});
