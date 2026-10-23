import type { Metadata } from "next";
import Link from "next/link";
import { FactCheckShell } from "@/components/factcheck/FactCheckShell";
import { personAsCandidate } from "@/components/factcheck/util";
import { CountsInline, VerdictBar } from "@/components/factcheck/verdicts";
import { Avatar } from "@/components/public/ui";
import { listPersonProfiles, type PersonProfile } from "@/lib/factchecks-public";
import { getBaseUrl } from "@/lib/share-server";

// Mesmas leituras (cache em memória de 60 s) do perfil; a página é dinâmica como as outras de checagens.
export async function generateMetadata(): Promise<Metadata> {
  const base = await getBaseUrl();
  const title = "Candidatos";
  const description = "Quem tem checagens publicadas: a contagem por veredito de cada candidato, com os mesmos critérios para todos.";
  const url = `${base}/candidatos`;
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { type: "website", url, title, description, siteName: "Checagem ao vivo", locale: "pt_BR" },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default async function CandidatosPage() {
  let people: PersonProfile[] | null = null;
  try {
    people = await listPersonProfiles();
  } catch (e) {
    console.error("[candidatos] falha ao listar:", (e as Error).message);
  }

  return (
    <FactCheckShell current="candidatos">
      <div className="hm-wrap fc-wrap">
        <header className="fc-pagehead">
          <h1 className="fc-h1">Candidatos</h1>
          <p className="fc-lede">
            A contagem de checagens publicadas de cada candidato, por veredito. A contagem não é um placar: mostra só o que a redação checou, com os
            mesmos critérios para todos. <Link href="/metodologia#imparcialidade">Como garantimos a imparcialidade</Link>.
          </p>
        </header>

        {!people ? (
          <p className="fc-empty">Não foi possível carregar os candidatos agora. Tente novamente em instantes.</p>
        ) : people.length === 0 ? (
          <div className="fc-empty" role="status">
            <p className="fc-empty-title">Ainda não há candidatos com checagens publicadas.</p>
            <p className="fc-empty-actions">
              <Link href="/checagens" className="fc-btn">
                Ver as checagens
              </Link>
              <Link href="/" className="fc-btn">
                Debates
              </Link>
            </p>
          </div>
        ) : (
          <ul className="fc-rows fc-people" aria-label="Candidatos">
            {people.map((p) => (
              <li key={p.id}>
                <article className="fc-person-row">
                  <Avatar candidate={personAsCandidate({ id: p.id, name: p.name, party: p.party, color: p.color, photo_url: p.photo_url })} size={48} />
                  <div className="fc-person-id">
                    <h2 className="fc-person-name">
                      <Link href={`/candidatos/${p.id}`} className="fc-row-link">
                        {p.name}
                      </Link>
                    </h2>
                    <p className="fc-dim">{[p.party, p.role].filter(Boolean).join(" · ") || "Sem partido informado"}</p>
                  </div>
                  <div className="fc-person-bar">
                    <VerdictBar counts={p.counts} total={p.total} size="sm" bare />
                    <CountsInline counts={p.counts} />
                  </div>
                  <p className="fc-person-total">
                    <b className="pv-tabular">{p.total}</b>
                    <span>{p.total === 1 ? "checagem" : "checagens"}</span>
                  </p>
                </article>
              </li>
            ))}
          </ul>
        )}
      </div>
    </FactCheckShell>
  );
}
