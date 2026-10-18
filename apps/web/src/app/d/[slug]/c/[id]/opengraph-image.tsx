import { VERDICT_LABEL, type Verdict } from "@debate/shared";
import { notFound } from "next/navigation";
import { ImageResponse } from "next/og";
import { slugExists } from "@/lib/feed";
import { OG_VERDICT_COLOR, getBaseUrl, getShareClaim, getShareDebate, hostOf, truncate } from "@/lib/share-server";

export const revalidate = 60;
export const alt = "Checagem de fato";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const INK = "#1a1a1a";
const MUTED = "#5f5f5a";
const PAPER = "#fbfaf6";

function Glyph({ verdict }: { verdict: Verdict }) {
  const p = { width: 34, height: 34, viewBox: "0 0 24 24", fill: "none", stroke: "#fff", strokeWidth: 3.2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  if (verdict === "verdadeiro") return <svg {...p}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>;
  if (verdict === "falso") return <svg {...p}><path d="M6 6l12 12M18 6L6 18" /></svg>;
  if (verdict === "impreciso") return <svg {...p}><path d="M5 9.5c3-3 5 3 7 0s4-3 7 0M5 16c3-3 5 3 7 0s4-3 7 0" /></svg>;
  if (verdict === "enganoso") return <svg {...p}><path d="M12 5v9M12 19v.01" /></svg>;
  return <svg {...p}><path d="M9 9a3 3 0 1 1 4.5 2.6c-1 .6-1.5 1.2-1.5 2.4M12 19v.01" /></svg>;
}

export default async function Image({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const [debate, claim, base] = await Promise.all([getShareDebate(slug), getShareClaim(slug, id), getBaseUrl()]);
  // 404 para slug inexistente ou checagem inexistente num debate lido; banco fora do ar gera a imagem genérica.
  if ((debate && !claim) || (!debate && !(await slugExists(slug)))) notFound();
  const host = hostOf(base);
  const accent = claim?.candidate?.color ?? "#444444";
  const verdict: Verdict = claim?.verdict ?? "sem_dados";
  const vColor = OG_VERDICT_COLOR[verdict];
  const quote = truncate(claim?.quote ?? "Checagem não encontrada", 180);
  const quoteSize = quote.length > 120 ? 38 : quote.length > 70 ? 44 : 54;
  const explanation = claim?.explanation ? truncate(claim.explanation, 130) : "";

  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", background: PAPER, color: INK, padding: "48px 64px", borderTop: `14px solid ${accent}` }}>
        <div style={{ display: "flex", fontSize: 26, color: MUTED, letterSpacing: 0.5 }}>{truncate(debate?.title ?? "Debate", 80)}</div>
        {claim?.candidate ? (
          <div style={{ display: "flex", alignItems: "center", marginTop: 26 }}>
            <div style={{ display: "flex", width: 14, height: 40, background: accent, marginRight: 16 }} />
            <div style={{ display: "flex", fontSize: 38, fontWeight: 700, color: accent }}>{claim.candidate.name}</div>
          </div>
        ) : null}
        <div style={{ display: "flex", flexGrow: 1, flexShrink: 1, alignItems: "center", margin: "12px 0", fontFamily: "Georgia, 'Times New Roman', serif", fontSize: quoteSize, lineHeight: 1.18, fontWeight: 600 }}>
          {`“${quote}”`}
        </div>
        <div style={{ display: "flex", alignItems: "center" }}>
          <div style={{ display: "flex", alignItems: "center", background: vColor, color: "#fff", borderRadius: 14, padding: "10px 26px 10px 18px" }}>
            <Glyph verdict={verdict} />
            <div style={{ display: "flex", marginLeft: 14, fontSize: 40, fontWeight: 800, textTransform: "uppercase", letterSpacing: 1 }}>{VERDICT_LABEL[verdict]}</div>
          </div>
        </div>
        {explanation ? <div style={{ display: "flex", marginTop: 22, fontSize: 26, lineHeight: 1.3, color: "#33332f" }}>{explanation}</div> : null}
        <div style={{ display: "flex", marginTop: 26, paddingTop: 16, borderTop: "2px solid #deddd6", fontSize: 24, color: MUTED }}>
          {`Checagem ao vivo · ${host}`}
        </div>
      </div>
    ),
    size,
  );
}
