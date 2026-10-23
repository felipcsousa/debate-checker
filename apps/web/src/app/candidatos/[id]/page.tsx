import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { FactCheckList } from "@/components/factcheck/FactCheckCard";
import { FactCheckShell } from "@/components/factcheck/FactCheckShell";
import { personAsCandidate } from "@/components/factcheck/util";
import { VerdictBar } from "@/components/factcheck/verdicts";
import { Avatar } from "@/components/public/ui";
import { getPersonProfile, listFactChecks, parseListFilters, type ListResult } from "@/lib/factchecks-public";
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
    <FactCheckShell current="candidatos">
      <div className="hm-wrap fc-wrap">
        <nav className="fc-crumbs fc-crumbs-page" aria-label="Caminho">
          <Link href="/candidatos">Candidatos</Link>
          <span aria-hidden="true">›</span>
          <span>{profile.name}</span>
        </nav>

        <header className="fc-profile">
          <Avatar candidate={candidate} size={88} />
          <div>
            <h1 className="fc-h1">{profile.name}</h1>
            {sub && <p className="fc-lede">{sub}</p>}
          </div>
        </header>

        <section aria-labelledby="fc-counts" className="fc-panel">
          <h2 id="fc-counts" className="fc-panel-head">
            <b className="pv-tabular">{profile.total}</b>
            <span>{profile.total === 1 ? "checagem publicada" : "checagens publicadas"}</span>
          </h2>
          <VerdictBar counts={profile.counts} total={profile.total} hrefFor={(v) => `/checagens?pessoa=${profile.id}&veredito=${v}`} />
          <p className="fc-dim fc-counts-note">
            A contagem mostra só o que foi checado e publicado. Não é um placar nem uma nota: os mesmos critérios valem para todos os candidatos.{" "}
            <Link href="/metodologia#imparcialidade">Saiba mais</Link>.
          </p>
        </section>

        <section aria-labelledby="fc-list" className="fc-block">
          <h2 id="fc-list" className="fc-block-h">
            Checagens publicadas
          </h2>
          {!list ? (
            <p className="fc-empty">Não foi possível carregar as checagens agora. Tente novamente em instantes.</p>
          ) : list.items.length === 0 ? (
            <div className="fc-empty" role="status">
              <p className="fc-empty-title">Ainda não há checagens publicadas sobre {profile.name}.</p>
              <p className="fc-empty-actions">
                <Link href="/checagens" className="fc-btn">
                  Ver todas as checagens
                </Link>
              </p>
            </div>
          ) : (
            <FactCheckList items={list.items} label={`Checagens sobre ${profile.name}`} />
          )}
          <nav className="fc-pager" aria-label="Paginação">
            {depois ? (
              <Link href={`/candidatos/${profile.id}`} className="fc-btn">
                Voltar ao início
              </Link>
            ) : (
              <span />
            )}
            {list && list.items.length > 0 && (
              <p className="fc-pager-info pv-tabular">
                {list.items.length} nesta página · {profile.total} no total
              </p>
            )}
            {list?.next ? (
              <Link href={`/candidatos/${profile.id}?depois=${encodeURIComponent(list.next)}`} className="fc-btn is-primary" rel="next">
                Ver mais antigas
              </Link>
            ) : (
              <span />
            )}
          </nav>
        </section>
      </div>
    </FactCheckShell>
  );
}
