import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DebateView } from "@/components/DebateView";
import { getPublicDebateCached } from "@/lib/feed";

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
  return { title: debate?.title ?? "Debate" };
}

export default async function DebatePage({ params }: Props) {
  const { slug } = await params;
  const debate = await getPublicDebateCached(slug);
  if (!debate) notFound();
  return <DebateView slug={slug} initialDebate={debate} />;
}
