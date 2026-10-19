import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { VERDICT_LABEL } from "@debate/shared";
import { FactCheckCard } from "@/components/factcheck/FactCheckCard";
import { FactCheckShell } from "@/components/factcheck/FactCheckShell";
import { personAsCandidate } from "@/components/factcheck/util";
import { Avatar } from "@/components/public/ui";
import { getPersonProfile, listFactChecks, parseListFilters, type ListResult } from "@/lib/factchecks-public";
import { VERDICT_ORDER } from "@/lib/format";
import { getBaseUrl } from "@/lib/share-server";

// A paginação vem da URL (?depois=), então a página é dinâmica; as leituras têm cache em memória de 60 s.
type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const p = await getPersonProfile(id).catch(() => null);
  if (!p) return { title: "Candidato" };
  const base = await getBaseUrl();
  const url = `${base}/candidatos/${p.id}`;
  const title = `Checagens: ${p.name}`;
  const description = `${p.total > 0 ? `${p.total} ${p.total === 1 ? "checagem publicada" : "checagens publicadas"}` : "Checagens publicadas"} sobre o que ${p.name} diz nas redes e nos debates.`;
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { type: "profile", url, title, description, siteName: "Checagem ao vivo", locale: "pt_BR" },
    twitter: { card: "summary", title, description },
  };
}

export default async function CandidatePage({ params, searchParams }: Props) {
  const { id } = await params;
  const { depois } = parseListFilters(await searchParams);
  const profile = await getPersonProfile(id);
  if (!profile) notFound();
  // Cursor inválido já foi ignorado por parseListFilters; se a lista falhar, a página ainda mostra o perfil.
  const list: ListResult | null = await listFactChecks({ pessoa: profile.id, depois }, 12).catch((e) => {
    console.error("[candidatos] falha ao listar:", (e as Error).message);
    return null;
  });
  const candidate = personAsCandidate({ id: profile.id, name: profile.name, party: profile.party, color: profile.color, photo_url: profile.photo_url });
  const sub = [profile.role, profile.party].filter(Boolean).join(" · ");

  return (
    <FactCheckShell>
      <div className="hm-wrap fc-wrap">
        <header className="fc-profile">
          <Avatar candidate={candidate} size={88} />
          <div>
            <p className="hm-kicker">Candidato</p>
            <h1 className="fc-h1">{profile.name}</h1>
            {sub && <p className="fc-lede">{sub}</p>}
          </div>
        </header>

        <section aria-labelledby="fc-counts" className="fc-counts-wrap">
          <h2 id="fc-counts" className="hm-sub">
            Checagens por veredito
          </h2>
          <ul className="fc-counts">
            {VERDICT_ORDER.map((v) => (
              <li key={v} className={`pv-v-${v} ${profile.counts[v] === 0 ? "is-zero" : ""}`}>
                {profile.counts[v] > 0 ? (
                  <Link href={`/checagens?pessoa=${profile.id}&veredito=${v}`} aria-label={`${profile.counts[v]} ${VERDICT_LABEL[v]}`}>
                    <b className="pv-tabular">{profile.counts[v]}</b>
                    <span>{VERDICT_LABEL[v]}</span>
                  </Link>
                ) : (
                  <div aria-label={`0 ${VERDICT_LABEL[v]}`}>
                    <b className="pv-tabular">0</b>
                    <span>{VERDICT_LABEL[v]}</span>
                  </div>
                )}
              </li>
            ))}
          </ul>
          <p className="fc-dim fc-counts-note">
            A contagem mostra só o que foi checado e publicado. Não é um placar nem uma nota: os mesmos critérios valem para todos os candidatos.{" "}
            <Link href="/metodologia#imparcialidade">Saiba mais</Link>.
          </p>
        </section>

        <section aria-labelledby="fc-list" className="fc-counts-wrap">
          <h2 id="fc-list" className="hm-sub">
            Checagens publicadas
          </h2>
          {!list ? (
            <p className="hm-empty">Não foi possível carregar as checagens agora. Tente novamente em instantes.</p>
          ) : list.items.length === 0 ? (
            <p className="hm-empty">Ainda não há checagens publicadas sobre {profile.name}.</p>
          ) : (
            <ul className="fc-grid">
              {list.items.map((it) => (
                <li key={it.id}>
                  <FactCheckCard item={it} />
                </li>
              ))}
            </ul>
          )}
          <nav className="fc-pager" aria-label="Paginação">
            {depois && (
              <Link href={`/candidatos/${profile.id}`} className="fc-btn">
                Voltar ao início
              </Link>
            )}
            {list?.next && (
              <Link href={`/candidatos/${profile.id}?depois=${encodeURIComponent(list.next)}`} className="fc-btn is-primary" rel="next">
                Ver mais antigas
              </Link>
            )}
          </nav>
        </section>
      </div>
    </FactCheckShell>
  );
}
