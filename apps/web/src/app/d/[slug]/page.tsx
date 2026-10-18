import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DebateView } from "@/components/DebateView";
import { getPublicDebateCached } from "@/lib/feed";
import { getBaseUrl } from "@/lib/share-server";
import { SLUG_RE } from "@/lib/validate";

// ISR: o HTML vira cacheável (s-maxage) na CDN e no próprio Next; o feed ao vivo vem do cliente.
export const revalidate = 30;
// Lista vazia: nenhum debate pré-gerado no build; cada um é gerado no 1º acesso e revalidado.
export async function generateStaticParams(): Promise<{ slug: string }[]> {
  return [];
}

type Props = { params: Promise<{ slug: string }> };

// SSR só do debate (1 query, deduplicada com React.cache entre metadata e página).
// O histórico completo (segmentos/checagens) é buscado pelo cliente em /feed?since=0,
// que passa pela cache em memória do servidor.
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const debate = await getPublicDebateCached(slug).catch(() => null);
  const title = debate?.title ?? "Debate";
  if (!debate || !SLUG_RE.test(slug)) return { title };

  // Prévia de link (WhatsApp lê og:title/og:description): nomes dos candidatos + o que o site faz.
  const base = await getBaseUrl();
  const url = `${base}/d/${slug}`;
  const names = debate.candidates.map((c) => c.name).filter(Boolean).slice(0, 4).join(" × ");
  const description = names
    ? `${names}: checagem de fatos ao vivo, frase a frase, com placar de veracidade.`
    : "Checagem de fatos ao vivo, frase a frase, com placar de veracidade.";
  const image = `${url}/opengraph-image`;
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { type: "website", url, title, description, siteName: "Checagem ao vivo", locale: "pt_BR",
      images: [{ url: image, width: 1200, height: 630, alt: `${title}: checagem de fatos ao vivo` }] },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
}

export default async function DebatePage({ params }: Props) {
  const { slug } = await params;
  const debate = await getPublicDebateCached(slug);
  if (!debate) notFound();
  return <DebateView slug={slug} initialDebate={debate} />;
}
