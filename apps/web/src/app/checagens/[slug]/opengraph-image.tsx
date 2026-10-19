import { notFound } from "next/navigation";
import { ImageResponse } from "next/og";
import { VERDICT_LABEL } from "@debate/shared";
import { getPublicFactCheck } from "@/lib/factchecks-public";
import { OG_VERDICT_COLOR, getBaseUrl, hostOf, truncate } from "@/lib/share-server";

export const revalidate = 60;
export const alt = "Checagem publicada";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const base = await getBaseUrl();
  // 404 só para slug inexistente ou não publicado; banco fora do ar (throw) não vira imagem errada em cache.
  const fc = await getPublicFactCheck(slug);
  if (!fc) notFound();
  const color = OG_VERDICT_COLOR[fc.verdict];
  const label = VERDICT_LABEL[fc.verdict].toUpperCase();
  const headline = truncate(fc.headline, 150);
  const headSize = headline.length > 110 ? 44 : headline.length > 70 ? 52 : 62;
  const who = fc.person ? `${fc.person.name}${fc.person.party ? ` · ${fc.person.party}` : ""}` : "";

  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", background: "#fbfaf6", color: "#1a1a1a", padding: "48px 64px", borderTop: `14px solid ${color}` }}>
        <div style={{ display: "flex", alignItems: "center", fontSize: 26, fontWeight: 700, color: "#33332f", letterSpacing: 2, textTransform: "uppercase" }}>
          Checagem ao vivo · Checagens
        </div>
        <div style={{ display: "flex", marginTop: 30 }}>
          <div style={{ display: "flex", padding: "10px 28px", borderRadius: 10, background: color, color: "#ffffff", fontSize: 54, fontWeight: 800, letterSpacing: 3 }}>{label}</div>
        </div>
        <div style={{ display: "flex", flexGrow: 1, alignItems: "center", marginTop: 8 }}>
          <div style={{ display: "flex", fontSize: headSize, fontWeight: 700, lineHeight: 1.12, fontFamily: "Georgia, 'Times New Roman', serif" }}>{headline}</div>
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", marginTop: 20, paddingTop: 16, borderTop: "2px solid #deddd6", fontSize: 26, color: "#5f5f5a" }}>
          <div style={{ display: "flex" }}>{truncate(who, 60)}</div>
          <div style={{ display: "flex" }}>{hostOf(base)}</div>
        </div>
      </div>
    ),
    size,
  );
}
