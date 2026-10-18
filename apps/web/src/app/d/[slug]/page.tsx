import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DebateView } from "@/components/DebateView";
import { getDebateCached } from "@/lib/feed";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };

// SSR só do debate (1 query, deduplicada com React.cache entre metadata e página).
// O histórico completo (segmentos/checagens) é buscado pelo cliente em /feed?since=0,
// que passa pela cache em memória do servidor.
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const debate = await getDebateCached(slug).catch(() => null);
  return { title: debate?.title ?? "Debate" };
}

export default async function DebatePage({ params }: Props) {
  const { slug } = await params;
  const debate = await getDebateCached(slug);
  if (!debate) notFound();
  return <DebateView slug={slug} initialDebate={debate} />;
}
