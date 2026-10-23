import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { VERDICT_LABEL } from "@debate/shared";
import { FactCheckArticle } from "@/components/factcheck/FactCheckArticle";
import { FactCheckShell } from "@/components/factcheck/FactCheckShell";
import { JsonLd } from "@/components/factcheck/JsonLd";
import { buildClaimReviewJsonLd, getPublicFactCheck } from "@/lib/factchecks-public";
import { clip } from "@/lib/share";
import { getBaseUrl } from "@/lib/share-server";

// ISR de 60 s (e cache em memória de 60 s na leitura). Nenhuma checagem é pré-gerada no build.
export const revalidate = 60;
export async function generateStaticParams(): Promise<{ slug: string }[]> {
  return [];
}

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const fc = await getPublicFactCheck(slug).catch(() => null);
  if (!fc) return { title: "Checagem" };
  const base = await getBaseUrl();
  const url = `${base}/checagens/${fc.slug}`;
  const title = `${VERDICT_LABEL[fc.verdict]}: ${clip(fc.headline, 90)}`;
  const description = clip(fc.explanation || fc.claim, 200);
  const image = `${url}/opengraph-image`;
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      type: "article",
      url,
      title,
      description,
      siteName: "Checagem ao vivo",
      locale: "pt_BR",
      publishedTime: fc.published_at,
      modifiedTime: fc.updated_at,
      images: [{ url: image, width: 1200, height: 630, alt: `${VERDICT_LABEL[fc.verdict]}: ${fc.headline}` }],
    },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
}

export default async function FactCheckPage({ params }: Props) {
  const { slug } = await params;
  // Erro de banco lança: em runtime o ISR mantém a última versão boa em vez de cachear a tela de erro.
  const fc = await getPublicFactCheck(slug);
  if (!fc) notFound();
  const base = await getBaseUrl();
  return (
    <FactCheckShell current="checagens">
      <JsonLd data={buildClaimReviewJsonLd(fc, base)} />
      <div className="hm-wrap fc-wrap">
        <FactCheckArticle fc={fc} />
      </div>
    </FactCheckShell>
  );
}
