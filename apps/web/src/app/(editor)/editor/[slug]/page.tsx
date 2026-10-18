import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EditorDebate } from "@/components/EditorDebate";
import { getDebateCached } from "@/lib/feed";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const debate = await getDebateCached(slug).catch(() => null);
  return { title: `Editor · ${debate?.title ?? slug}`, robots: { index: false, follow: false } };
}

export default async function EditorDebatePage({ params }: Props) {
  const { slug } = await params;
  const debate = await getDebateCached(slug);
  if (!debate) notFound();
  return <EditorDebate slug={slug} initialDebate={debate} />;
}
