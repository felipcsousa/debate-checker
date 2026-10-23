/**
 * Checagens editoriais publicadas (docs/redes.md, seção 3): leitura pública do banco, JSON-LD ClaimReview
 * e utilidades de filtro/paginação das páginas /checagens, /candidatos e da home.
 *
 * Regras de privacidade: só entra o que tem status = 'published', e cada query seleciona os campos públicos
 * por nome (nunca SELECT *). ai_*, assignee, reviewer, priority, notas, eventos não públicos, texto/transcrição/
 * métricas dos posts e quem enviou o link não são lidos aqui.
 */
import {
  PLATFORMS,
  PLATFORM_LABELS,
  VERDICTS,
  VERDICT_LABEL,
  isVerdict,
  type Person,
  type Platform,
  type PublicFactCheck,
  type Source,
  type Verdict,
} from "@debate/shared";
import { query } from "./db";
import { validPhotoUrl } from "./photo";
import { SLUG_RE } from "./validate";

export const SITE_NAME = "Checagem ao vivo";
/** Cache em memória das leituras públicas (a mesma janela do ISR das outras páginas). */
export const FACTCHECK_TTL_MS = 60_000;
export const PAGE_SIZE = 12;
/** Slug de checagem: o backoffice gera até ~61 caracteres; aceitamos até 80. (O SLUG_RE do site, de 63, é para debates e pessoas.) */
export const FACTCHECK_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;

/* ------------------------------ datas de atualização ------------------------------ */

/**
 * Data da última atualização pública: a publicação ou, se houver, a correção pública mais recente (o que for maior).
 * Não usa fact_checks.updated_at: gravações internas (recheck da IA, prioridade, ocorrências) também o alteram.
 */
export function lastPublicUpdate(publishedAt: string, corrections: readonly { created_at: string }[]): string {
  let best = publishedAt;
  for (const c of corrections) if (Date.parse(c.created_at) > Date.parse(best)) best = c.created_at;
  return best;
}

/** A checagem teve atualização pública depois de publicada? */
export function wasUpdated(fc: Pick<PublicFactCheck, "published_at" | "updated_at">): boolean {
  return Date.parse(fc.updated_at) > Date.parse(fc.published_at);
}

/* ------------------------------ escala de vereditos ------------------------------ */

/**
 * ratingValue do schema.org (1 = pior, 5 = melhor). `sem_dados` fica no ponto médio: não confirma nem nega, e o
 * `alternateName` ("Sem dados suficientes") deixa claro que não é uma nota intermediária de veracidade.
 */
export const VERDICT_RATING: Record<Verdict, number> = {
  verdadeiro: 5,
  impreciso: 4,
  sem_dados: 3,
  enganoso: 2,
  falso: 1,
};
export const RATING_BEST = 5;
export const RATING_WORST = 1;

export function ratingValue(verdict: Verdict): number {
  return VERDICT_RATING[verdict];
}

/* ------------------------------------ URLs ------------------------------------ */

/** Só http(s): URLs vindas de coletores e da redação nunca viram href/JSON-LD com outro esquema (javascript:, data:). */
export function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (!v || v.length > 2000) return null;
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Fontes (jsonb): descarta entradas sem título ou com URL inválida. */
export function parseSources(raw: unknown): Source[] {
  if (!Array.isArray(raw)) return [];
  const out: Source[] = [];
  for (const s of raw) {
    const o = s as { title?: unknown; url?: unknown } | null;
    const url = safeHttpUrl(o?.url);
    if (!url) continue;
    const title = typeof o?.title === "string" ? o.title.trim() : "";
    out.push({ title: title || hostName(url), url });
  }
  return out;
}

export function hostName(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function platformLabel(p: Platform | "debate" | string): string {
  if (p === "debate") return "Debate";
  return (PLATFORM_LABELS as Record<string, string>)[p] ?? p;
}

/* ----------------------------------- JSON-LD ----------------------------------- */

type Occurrence = PublicFactCheck["occurrences"][number];

/** URL que identifica onde a afirmação apareceu: o post (ou a cópia arquivada, se foi apagado) ou a página do debate. */
export function occurrenceUrl(o: Occurrence, base: string): string | null {
  if (o.platform === "debate") return o.debate_slug ? `${base}/d/${o.debate_slug}` : null;
  if (o.deleted) return safeHttpUrl(o.archive_url) ?? safeHttpUrl(o.url);
  return safeHttpUrl(o.url);
}

/**
 * Marcação ClaimReview (schema.org) da checagem. `base` é a origem pública, sem barra final.
 * https://developers.google.com/search/docs/appearance/structured-data/factcheck
 */
export function buildClaimReviewJsonLd(fc: PublicFactCheck, base: string): Record<string, unknown> {
  const url = `${base}/checagens/${fc.slug}`;

  const appearances = fc.occurrences
    .map((o) => ({ url: occurrenceUrl(o, base), at: o.said_at }))
    .filter((a): a is { url: string; at: string | null } => a.url != null)
    .map((a) => ({ "@type": "CreativeWork", url: a.url, ...(a.at ? { datePublished: a.at } : {}) }));
  // A primeira aparição é a mais antiga com data; sem datas, a primeira da lista (que já vem em ordem cronológica).
  const dated = appearances.filter((a) => "datePublished" in a);
  const first =
    dated.length > 0
      ? dated.reduce((m, a) => (Date.parse(a.datePublished as string) < Date.parse(m.datePublished as string) ? a : m))
      : appearances[0];

  const claim: Record<string, unknown> = { "@type": "Claim" };
  if (fc.person) {
    claim.author = { "@type": "Person", name: fc.person.name, url: `${base}/candidatos/${fc.person.id}` };
  }
  if (first && "datePublished" in first) claim.datePublished = first.datePublished;
  if (appearances.length > 0) {
    claim.appearance = appearances;
    claim.firstAppearance = first;
  }

  const sources = fc.sources.map((s) => ({ "@type": "CreativeWork", name: s.title, url: s.url }));
  const modified = wasUpdated(fc) ? fc.updated_at : null;

  return {
    "@context": "https://schema.org",
    "@type": "ClaimReview",
    url,
    name: fc.headline || fc.claim,
    inLanguage: "pt-BR",
    claimReviewed: fc.claim,
    ...(fc.explanation ? { reviewBody: fc.explanation } : {}),
    datePublished: fc.published_at,
    ...(modified ? { dateModified: modified } : {}),
    author: { "@type": "Organization", name: SITE_NAME, url: base },
    reviewRating: {
      "@type": "Rating",
      ratingValue: ratingValue(fc.verdict),
      bestRating: RATING_BEST,
      worstRating: RATING_WORST,
      alternateName: VERDICT_LABEL[fc.verdict],
    },
    itemReviewed: claim,
    ...(sources.length > 0 ? { citation: sources } : {}),
  };
}

/** Serializa para dentro de <script type="application/ld+json">: nada no texto pode fechar a tag nem quebrar o script. */
export function jsonLdString(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/* ------------------------------- filtros e cursor ------------------------------- */

export interface ListFilters {
  /** id da pessoa (people.id) */
  pessoa?: string;
  veredito?: Verdict;
  /** plataforma do post, ou "debate" para falas de debate */
  plataforma?: Platform | "debate";
  tema?: string;
  /** cursor da página seguinte: "<published_at ISO com microssegundos>~<id>" */
  depois?: string;
}

const CURSOR_RE = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z)~(\d{1,10})$/;
const INT4_MAX = 2147483647;

/** Cursor "<published_at ISO com microssegundos>~<id>": data real e id que cabe num int4 (senão o cast do SQL estoura). */
export function parseCursor(value: string): { ts: string; id: number } | null {
  const m = CURSOR_RE.exec(value);
  if (!m) return null;
  const id = Number(m[2]);
  if (!Number.isSafeInteger(id) || id < 1 || id > INT4_MAX || Number.isNaN(Date.parse(m[1]!))) return null;
  return { ts: m[1]!, id };
}
const TOPIC_MAX = 80;

type RawParams = Record<string, string | string[] | undefined>;

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/** Lê e valida os parâmetros da URL; o que for inválido é ignorado (nunca vira SQL nem lança). */
export function parseListFilters(sp: RawParams): ListFilters {
  const out: ListFilters = {};
  const pessoa = first(sp.pessoa)?.trim();
  if (pessoa && SLUG_RE.test(pessoa)) out.pessoa = pessoa;
  const veredito = first(sp.veredito)?.trim();
  if (veredito && isVerdict(veredito)) out.veredito = veredito;
  const plataforma = first(sp.plataforma)?.trim();
  if (plataforma && (plataforma === "debate" || (PLATFORMS as readonly string[]).includes(plataforma))) {
    out.plataforma = plataforma as Platform | "debate";
  }
  const tema = first(sp.tema)?.trim();
  if (tema && tema.length <= TOPIC_MAX) out.tema = tema;
  const depois = first(sp.depois)?.trim();
  if (depois && parseCursor(depois)) out.depois = depois;
  return out;
}

/** Querystring dos filtros (sem o cursor, a menos que `depois` seja passado). */
export function filtersQuery(f: ListFilters, depois?: string): string {
  const q = new URLSearchParams();
  if (f.pessoa) q.set("pessoa", f.pessoa);
  if (f.veredito) q.set("veredito", f.veredito);
  if (f.plataforma) q.set("plataforma", f.plataforma);
  if (f.tema) q.set("tema", f.tema);
  if (depois) q.set("depois", depois);
  const s = q.toString();
  return s ? `?${s}` : "";
}

export function hasActiveFilters(f: ListFilters): boolean {
  return Boolean(f.pessoa || f.veredito || f.plataforma || f.tema);
}

/* ---------------------------------- cache ---------------------------------- */

interface CacheEntry<T> {
  promise: Promise<T>;
  expires: number;
}

/** Cache em memória com TTL e coalescência de requisições em voo; erros não são guardados. */
export class TtlCache<T> {
  private map = new Map<string, CacheEntry<T>>();
  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries: number,
  ) {}

  get(key: string, compute: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const hit = this.map.get(key);
    if (hit && hit.expires > now) return hit.promise;
    if (hit) this.map.delete(key);
    const entry: CacheEntry<T> = { promise: undefined as unknown as Promise<T>, expires: Infinity };
    entry.promise = compute().then(
      (v) => {
        entry.expires = Date.now() + this.ttlMs;
        return v;
      },
      (e) => {
        if (this.map.get(key) === entry) this.map.delete(key);
        throw e;
      },
    );
    this.map.set(key, entry);
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
    return entry.promise;
  }
}

const g = globalThis as unknown as {
  __fcDetail?: TtlCache<PublicFactCheck | null>;
  __fcList?: TtlCache<ListResult>;
  __fcFacets?: TtlCache<Facets>;
  __fcPerson?: TtlCache<PersonProfile | null>;
  __fcCounts?: TtlCache<VerdictCounts>;
  __fcPeople?: TtlCache<PersonProfile[]>;
};
const detailCache = (g.__fcDetail ??= new TtlCache<PublicFactCheck | null>(FACTCHECK_TTL_MS, 300));
const listCache = (g.__fcList ??= new TtlCache<ListResult>(FACTCHECK_TTL_MS, 200));
const facetsCache = (g.__fcFacets ??= new TtlCache<Facets>(FACTCHECK_TTL_MS, 1));
const personCache = (g.__fcPerson ??= new TtlCache<PersonProfile | null>(FACTCHECK_TTL_MS, 100));
const countsCache = (g.__fcCounts ??= new TtlCache<VerdictCounts>(FACTCHECK_TTL_MS, 100));
const peopleCache = (g.__fcPeople ??= new TtlCache<PersonProfile[]>(FACTCHECK_TTL_MS, 1));

/* ---------------------------------- consultas ---------------------------------- */

export type PublicPerson = NonNullable<PublicFactCheck["person"]>;

export interface FactCheckSummary {
  id: number;
  slug: string;
  claim: string;
  headline: string;
  verdict: Verdict;
  topic: string | null;
  person: PublicPerson | null;
  published_at: string;
  occurrences: number;
  /** plataformas das ocorrências (sem repetir; "debate" para falas de debate) */
  platforms: string[];
}

export interface ListResult {
  items: FactCheckSummary[];
  /** cursor da próxima página; null no fim da lista */
  next: string | null;
}

export interface Facets {
  people: { id: string; name: string; count: number }[];
  topics: { topic: string; count: number }[];
  platforms: (Platform | "debate")[];
}

export interface PersonProfile extends Pick<Person, "id" | "name" | "party" | "role" | "color" | "photo_url"> {
  counts: Record<Verdict, number>;
  total: number;
}

/** Condição base de tudo que é público. */
const PUBLISHED = `f.status = 'published' AND f.slug IS NOT NULL AND f.verdict IS NOT NULL AND f.published_at IS NOT NULL`;

function toPerson(r: { p_id: string | null; p_name: string | null; p_party: string | null; p_color: string | null; p_photo: string | null }): PublicPerson | null {
  if (!r.p_id || !r.p_name) return null;
  return {
    id: r.p_id,
    name: r.p_name,
    party: r.p_party,
    color: r.p_color,
    photo_url: r.p_photo && validPhotoUrl(r.p_photo) ? r.p_photo : null,
  };
}

function iso(d: Date | string | null): string {
  return (d instanceof Date ? d : new Date(d ?? 0)).toISOString();
}

interface ListRow {
  id: number;
  slug: string;
  claim: string;
  headline: string | null;
  verdict: Verdict;
  topic: string | null;
  published_at: Date;
  cur: string;
  occ: number;
  plats: (string | null)[] | null;
  p_id: string | null;
  p_name: string | null;
  p_party: string | null;
  p_color: string | null;
  p_photo: string | null;
}

/** Condições SQL dos filtros (sem o cursor). `semVeredito` ignora o filtro de veredito: é a base da barra de resumo. */
function filterClauses(f: ListFilters, add: (v: unknown) => string, semVeredito = false): string[] {
  const where: string[] = [];
  if (f.pessoa) where.push(`f.person_id = ${add(f.pessoa)}`);
  if (f.veredito && !semVeredito) where.push(`f.verdict = ${add(f.veredito)}`);
  if (f.tema) where.push(`lower(btrim(f.topic)) = lower(btrim(${add(f.tema)}::text))`);
  if (f.plataforma === "debate") {
    where.push(`EXISTS (SELECT 1 FROM claim_occurrences o WHERE o.fact_check_id = f.id AND o.debate_claim_id IS NOT NULL)`);
  } else if (f.plataforma) {
    where.push(
      `EXISTS (SELECT 1 FROM claim_occurrences o JOIN social_posts sp ON sp.id = o.post_id WHERE o.fact_check_id = f.id AND sp.platform = ${add(f.plataforma)})`,
    );
  }
  return where;
}

async function listUncached(f: ListFilters, limit: number): Promise<ListResult> {
  const params: unknown[] = [];
  const add = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  const where: string[] = [PUBLISHED, ...filterClauses(f, add)];
  const cursor = f.depois ? parseCursor(f.depois) : null;
  if (cursor) where.push(`(f.published_at, f.id) < (${add(cursor.ts)}::timestamptz, ${add(cursor.id)}::int)`);
  const lim = add(limit + 1);
  const rows = await query<ListRow>(
    `SELECT f.id, f.slug, f.claim, f.headline, f.verdict, f.topic, f.published_at,
            to_char(f.published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cur,
            (SELECT count(*) FROM claim_occurrences o WHERE o.fact_check_id = f.id) AS occ,
            (SELECT array_agg(DISTINCT CASE WHEN o.debate_claim_id IS NOT NULL THEN 'debate' ELSE sp.platform END)
               FROM claim_occurrences o LEFT JOIN social_posts sp ON sp.id = o.post_id WHERE o.fact_check_id = f.id) AS plats,
            p.id AS p_id, p.name AS p_name, p.party AS p_party, p.color AS p_color, p.photo_url AS p_photo
       FROM fact_checks f LEFT JOIN people p ON p.id = f.person_id
      WHERE ${where.join(" AND ")}
      ORDER BY f.published_at DESC, f.id DESC
      LIMIT ${lim}`,
    params,
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({
      id: r.id,
      slug: r.slug,
      claim: r.claim,
      headline: r.headline?.trim() || r.claim,
      verdict: r.verdict,
      topic: r.topic,
      person: toPerson(r),
      published_at: iso(r.published_at),
      occurrences: Number(r.occ),
      platforms: (r.plats ?? []).filter((x): x is string => Boolean(x)),
    })),
    next: rows.length > limit && last ? `${last.cur}~${last.id}` : null,
  };
}

/** Checagens publicadas, da mais recente para a mais antiga, com filtros e cursor. */
export function listFactChecks(filters: ListFilters = {}, limit = PAGE_SIZE): Promise<ListResult> {
  return listCache.get(JSON.stringify([filters, limit]), () => listUncached(filters, limit));
}

/** As últimas checagens publicadas (home). */
export function getRecentFactChecks(limit = 6): Promise<FactCheckSummary[]> {
  return listFactChecks({}, limit).then((r) => r.items);
}

/** Opções dos filtros: só o que existe entre as publicadas. */
export function getFacets(): Promise<Facets> {
  return facetsCache.get("facets", async () => {
    const [people, topics, platforms] = await Promise.all([
      query<{ id: string; name: string; n: number }>(
        `SELECT p.id, p.name, count(*) AS n
           FROM fact_checks f JOIN people p ON p.id = f.person_id
          WHERE ${PUBLISHED}
          GROUP BY p.id, p.name ORDER BY n DESC, p.name LIMIT 60`,
      ),
      query<{ topic: string; n: number }>(
        // Agrupa sem diferenciar maiúsculas: a IA grava "economia" e a redação digita "Economia".
        `SELECT min(btrim(f.topic)) AS topic, count(*) AS n
           FROM fact_checks f
          WHERE ${PUBLISHED} AND f.topic IS NOT NULL AND btrim(f.topic) <> ''
          GROUP BY lower(btrim(f.topic)) ORDER BY n DESC, lower(btrim(f.topic)) LIMIT 40`,
      ),
      query<{ platform: string }>(
        `SELECT DISTINCT sp.platform AS platform
           FROM claim_occurrences o
           JOIN fact_checks f ON f.id = o.fact_check_id
           JOIN social_posts sp ON sp.id = o.post_id
          WHERE ${PUBLISHED}
         UNION
         SELECT 'debate'
          WHERE EXISTS (SELECT 1 FROM claim_occurrences o JOIN fact_checks f ON f.id = o.fact_check_id
                         WHERE ${PUBLISHED} AND o.debate_claim_id IS NOT NULL)`,
      ),
    ]);
    const known = new Set<string>([...PLATFORMS, "debate"]);
    return {
      people: people.map((p) => ({ id: p.id, name: p.name, count: Number(p.n) })),
      topics: topics.map((t) => ({ topic: t.topic, count: Number(t.n) })),
      platforms: platforms.map((p) => p.platform).filter((p) => known.has(p)) as (Platform | "debate")[],
    };
  });
}

/** Contagem de checagens publicadas por veredito. */
export interface VerdictCounts {
  counts: Record<Verdict, number>;
  total: number;
}

function emptyCounts(): Record<Verdict, number> {
  return Object.fromEntries(VERDICTS.map((v) => [v, 0])) as Record<Verdict, number>;
}

/** Contagem por veredito dentro dos filtros (o de veredito e o cursor ficam de fora: a barra mostra o todo e serve de atalho para filtrar). */
export function getVerdictCounts(filters: ListFilters = {}): Promise<VerdictCounts> {
  const f: ListFilters = {};
  if (filters.pessoa) f.pessoa = filters.pessoa;
  if (filters.plataforma) f.plataforma = filters.plataforma;
  if (filters.tema) f.tema = filters.tema;
  return countsCache.get(JSON.stringify([f.pessoa, f.plataforma, f.tema]), async () => {
    const params: unknown[] = [];
    const add = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    const where = [PUBLISHED, ...filterClauses(f, add, true)];
    const rows = await query<{ verdict: Verdict; n: number }>(
      `SELECT f.verdict, count(*) AS n FROM fact_checks f WHERE ${where.join(" AND ")} GROUP BY f.verdict`,
      params,
    );
    const counts = emptyCounts();
    for (const r of rows) if (isVerdict(r.verdict)) counts[r.verdict] = Number(r.n);
    return { counts, total: VERDICTS.reduce((s, v) => s + counts[v], 0) };
  });
}

/** Pessoas com página pública (mesma regra de getPersonProfile), com a contagem por veredito; em ordem alfabética (a ordem não sugere ranking). */
export function listPersonProfiles(): Promise<PersonProfile[]> {
  return peopleCache.get("people", async () => {
    const [people, counts] = await Promise.all([
      query<Pick<Person, "id" | "name" | "party" | "role" | "color" | "photo_url" | "active">>(
        `SELECT id, name, party, role, color, photo_url, active FROM people`,
      ),
      query<{ person_id: string; verdict: Verdict; n: number }>(
        `SELECT f.person_id, f.verdict, count(*) AS n FROM fact_checks f WHERE ${PUBLISHED} AND f.person_id IS NOT NULL GROUP BY f.person_id, f.verdict`,
      ),
    ]);
    const byPerson = new Map<string, Record<Verdict, number>>();
    for (const c of counts) {
      if (!isVerdict(c.verdict)) continue;
      const m = byPerson.get(c.person_id) ?? emptyCounts();
      m[c.verdict] = Number(c.n);
      byPerson.set(c.person_id, m);
    }
    const out: PersonProfile[] = [];
    for (const p of people) {
      if (!SLUG_RE.test(p.id)) continue;
      const byVerdict = byPerson.get(p.id) ?? emptyCounts();
      const total = VERDICTS.reduce((s, v) => s + byVerdict[v], 0);
      if (total === 0 && !p.active) continue;
      out.push({
        id: p.id,
        name: p.name,
        party: p.party,
        role: p.role,
        color: p.color,
        photo_url: p.photo_url && validPhotoUrl(p.photo_url) ? p.photo_url : null,
        counts: byVerdict,
        total,
      });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  });
}

interface DetailRow {
  id: number;
  slug: string;
  claim: string;
  topic: string | null;
  verdict: Verdict;
  headline: string | null;
  explanation: string | null;
  sources: unknown;
  published_at: Date;
  p_id: string | null;
  p_name: string | null;
  p_party: string | null;
  p_color: string | null;
  p_photo: string | null;
}

interface OccRow {
  quote: string;
  said_at: Date | null;
  platform: string | null;
  url: string | null;
  archive_url: string | null;
  deleted_at: Date | null;
  is_debate: boolean;
  debate_slug: string | null;
}

async function detailUncached(slug: string): Promise<PublicFactCheck | null> {
  const rows = await query<DetailRow>(
    `SELECT f.id, f.slug, f.claim, f.topic, f.verdict, f.headline, f.explanation, f.sources, f.published_at,
            p.id AS p_id, p.name AS p_name, p.party AS p_party, p.color AS p_color, p.photo_url AS p_photo
       FROM fact_checks f LEFT JOIN people p ON p.id = f.person_id
      WHERE f.slug = $1 AND ${PUBLISHED}`,
    [slug],
  );
  const r = rows[0];
  if (!r || !isVerdict(r.verdict)) return null;

  const [occ, corr] = await Promise.all([
    query<OccRow>(
      `SELECT o.quote, COALESCE(o.said_at, sp.posted_at) AS said_at, sp.platform, sp.url, sp.archive_url, sp.deleted_at,
              (o.debate_claim_id IS NOT NULL) AS is_debate, d.slug AS debate_slug
         FROM claim_occurrences o
         LEFT JOIN social_posts sp ON sp.id = o.post_id
         LEFT JOIN claims c ON c.id = o.debate_claim_id
         LEFT JOIN debates d ON d.id = c.debate_id
        WHERE o.fact_check_id = $1
        ORDER BY COALESCE(o.said_at, sp.posted_at, o.created_at) ASC, o.id ASC`,
      [r.id],
    ),
    // Correções: só eventos marcados como públicos e do tipo "corrected", com texto.
    query<{ note: string; created_at: Date }>(
      `SELECT e.note, e.created_at
         FROM fact_check_events e
        WHERE e.fact_check_id = $1 AND e.public = true AND e.kind = 'corrected' AND e.note IS NOT NULL AND btrim(e.note) <> ''
        ORDER BY e.created_at DESC, e.id DESC`,
      [r.id],
    ),
  ]);

  const corrections = corr.map((c) => ({ note: c.note.trim(), created_at: iso(c.created_at) }));
  return {
    id: r.id,
    slug: r.slug,
    claim: r.claim,
    person: toPerson(r),
    topic: r.topic,
    verdict: r.verdict,
    headline: r.headline?.trim() || r.claim,
    explanation: r.explanation?.trim() ?? "",
    sources: parseSources(r.sources),
    published_at: iso(r.published_at),
    updated_at: lastPublicUpdate(iso(r.published_at), corrections),
    occurrences: occ.map((o) => {
      const platform: Platform | "debate" = o.is_debate ? "debate" : ((o.platform as Platform | null) ?? "site");
      return {
        quote: o.quote,
        said_at: o.said_at ? iso(o.said_at) : null,
        platform,
        url: o.is_debate ? null : safeHttpUrl(o.url),
        archive_url: safeHttpUrl(o.archive_url),
        deleted: o.deleted_at != null,
        debate_slug: o.is_debate ? o.debate_slug : null,
      };
    }),
    corrections,
  };
}

/** Checagem publicada pelo slug; null se não existe ou não está publicada. */
export function getPublicFactCheck(slug: string): Promise<PublicFactCheck | null> {
  if (!FACTCHECK_SLUG_RE.test(slug)) return Promise.resolve(null);
  return detailCache.get(slug, () => detailUncached(slug));
}

/** Perfil público de uma pessoa, com a contagem de checagens publicadas por veredito. */
export function getPersonProfile(id: string): Promise<PersonProfile | null> {
  if (!SLUG_RE.test(id)) return Promise.resolve(null);
  return personCache.get(id, async () => {
    const [people, counts] = await Promise.all([
      query<Pick<Person, "id" | "name" | "party" | "role" | "color" | "photo_url" | "active">>(
        `SELECT id, name, party, role, color, photo_url, active FROM people WHERE id = $1`,
        [id],
      ),
      query<{ verdict: Verdict; n: number }>(
        `SELECT f.verdict, count(*) AS n FROM fact_checks f WHERE ${PUBLISHED} AND f.person_id = $1 GROUP BY f.verdict`,
        [id],
      ),
    ]);
    const p = people[0];
    if (!p) return null;
    const byVerdict = Object.fromEntries(VERDICTS.map((v) => [v, 0])) as Record<Verdict, number>;
    for (const c of counts) if (isVerdict(c.verdict)) byVerdict[c.verdict] = Number(c.n);
    const total = VERDICTS.reduce((s, v) => s + byVerdict[v], 0);
    // Pessoa inativa e sem nada publicado não tem página pública.
    if (total === 0 && !p.active) return null;
    return {
      id: p.id,
      name: p.name,
      party: p.party,
      role: p.role,
      color: p.color,
      photo_url: p.photo_url && validPhotoUrl(p.photo_url) ? p.photo_url : null,
      counts: byVerdict,
      total,
    };
  });
}
