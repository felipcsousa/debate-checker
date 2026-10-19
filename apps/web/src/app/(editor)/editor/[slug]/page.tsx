import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EditorDebate } from "@/components/EditorDebate";
import { getDebateCached, getPublicDebateCached } from "@/lib/feed";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const debate = await getDebateCached(slug).catch(() => null);
  return { title: `Editor · ${debate?.title ?? slug}`, robots: { index: false, follow: false } };
}

export default async function EditorDebatePage({ params }: Props) {
  const { slug } = await params;
  // Linha pública: o HTML sai antes da autenticação, então nada de source_url, batimento do worker ou format_hint.
  // O painel recebe o debate completo pelo feed do editor (com token).
  const debate = await getPublicDebateCached(slug);
  if (!debate) notFound();
  return <EditorDebate slug={slug} initialDebate={debate} />;
}
