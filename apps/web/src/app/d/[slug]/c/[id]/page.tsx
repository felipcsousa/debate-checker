import { VERDICT_LABEL } from "@debate/shared";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { slugExists } from "@/lib/feed";
import { SLUG_RE } from "@/lib/validate";
import { getBaseUrl, getShareClaim, getShareDebate, truncate } from "@/lib/share-server";
import { Redirect } from "./Redirect";

// Atrás do Cloudflare: evita uma ida ao Postgres por rastreador. (Definir PUBLIC_BASE_URL evita
// que a leitura de headers() torne a rota dinâmica e mantém o ISR.)
export const revalidate = 60;

type Props = { params: Promise<{ slug: string; id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug, id } = await params;
  const [debate, claim, base] = await Promise.all([getShareDebate(slug), getShareClaim(slug, id), getBaseUrl()]);
  const debateTitle = debate?.title ?? "Debate";
  const pageUrl = `${base}/d/${slug}`;

  if (!debate || !claim) {
    // Checagem inexistente/oculta/duplicada: cartão do debate.
    return {
      title: debateTitle,
      description: "Checagem de fatos ao vivo, em tempo real.",
      alternates: { canonical: pageUrl },
      openGraph: { type: "website", url: pageUrl, title: debateTitle, siteName: "Checagem ao vivo", locale: "pt_BR",
        images: [{ url: `${pageUrl}/opengraph-image`, width: 1200, height: 630 }] },
      twitter: { card: "summary_large_image", title: debateTitle, images: [`${pageUrl}/opengraph-image`] },
    };
  }

  const url = `${base}/d/${slug}/c/${claim.id}`;
  const image = `${url}/opengraph-image`;
  const title = `“${truncate(claim.quote, 90)}” — ${VERDICT_LABEL[claim.verdict].toUpperCase()} | ${debateTitle}`;
  const description = truncate(claim.explanation || `Checagem de fatos ao vivo: ${debateTitle}.`, 200);
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { type: "article", url, title, description, siteName: "Checagem ao vivo", locale: "pt_BR",
      images: [{ url: image, width: 1200, height: 630, alt: `${VERDICT_LABEL[claim.verdict]}: ${truncate(claim.quote, 100)}` }] },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
}

export default async function ClaimSharePage({ params }: Props) {
  const { slug, id } = await params;
  if (!SLUG_RE.test(slug) || !/^\d{1,12}$/.test(id)) notFound();
  // Debate inexistente: 404 (se só a checagem não existe, ainda redireciona para o debate).
  if (!(await slugExists(slug))) notFound();
  // URL relativa: segue o domínio de quem abriu o link.
  const target = `/d/${slug}?c=${encodeURIComponent(id)}`;
  return (
    <>
      <Redirect to={target} />
      <p style={{ font: "16px/1.5 system-ui, sans-serif", padding: "2rem 1rem", textAlign: "center" }}>
        Abrindo a checagem… <a href={target}>Clique aqui se não for redirecionado.</a>
      </p>
    </>
  );
}
