import { VERDICT_LABEL, type Verdict } from "@debate/shared";
import { ImageResponse } from "next/og";
import { Glyph } from "@/lib/og-glyph";
import { OG_VERDICT_COLOR, getBaseUrl, getShareClaim, getShareDebate, hostOf, truncate } from "@/lib/share-server";

// Imagem vertical (1080×1920) da checagem, para stories do Instagram e status do WhatsApp.
// Zonas seguras: ~230px no topo e ~270px embaixo ficam livres (barra do perfil e campo de resposta).
// O texto mais longo (título 70, citação 200, explicação 180 caracteres) soma ~900px dos ~1400px úteis.
export const revalidate = 60;

const INK = "#1a1a1a";
const MUTED = "#5f5f5a";
const PAPER = "#fbfaf6";
const SIZE = { width: 1080, height: 1920 };

export async function GET(_req: Request, { params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const [debate, claim, base] = await Promise.all([getShareDebate(slug), getShareClaim(slug, id), getBaseUrl()]);
  if (!debate || !claim) return new Response("Checagem não encontrada", { status: 404, headers: { "Cache-Control": "public, s-maxage=60" } });

  const host = hostOf(base);
  const accent = claim.candidate?.color ?? "#444444";
  const verdict: Verdict = claim.verdict;
  const vColor = OG_VERDICT_COLOR[verdict];
  const quote = truncate(claim.quote, 200);
  const quoteSize = quote.length > 140 ? 48 : quote.length > 90 ? 58 : 72;
  const explanation = claim.explanation ? truncate(claim.explanation, 180) : "";

  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", background: PAPER, color: INK, padding: "230px 84px 270px", borderTop: `26px solid ${accent}` }}>
        <div style={{ display: "flex", alignItems: "center", fontSize: 34, fontWeight: 700, color: "#c62828", letterSpacing: 3, textTransform: "uppercase" }}>
          <div style={{ display: "flex", width: 22, height: 22, borderRadius: 11, background: "#c62828", marginRight: 18 }} />
          Checagem de fatos
        </div>
        <div style={{ display: "flex", marginTop: 30, fontSize: 38, lineHeight: 1.25, color: MUTED }}>{truncate(debate.title, 70)}</div>
        {claim.candidate ? (
          <div style={{ display: "flex", alignItems: "center", marginTop: 64 }}>
            <div style={{ display: "flex", width: 20, height: 68, background: accent, marginRight: 24 }} />
            <div style={{ display: "flex", fontSize: 64, fontWeight: 700, color: accent }}>{truncate(claim.candidate.name, 32)}</div>
          </div>
        ) : null}
        <div style={{ display: "flex", flexGrow: 1, flexShrink: 1, alignItems: "center", margin: "40px 0", fontFamily: "Georgia, 'Times New Roman', serif", fontSize: quoteSize, lineHeight: 1.22, fontWeight: 600 }}>
          {`“${quote}”`}
        </div>
        <div style={{ display: "flex", alignItems: "center" }}>
          <div style={{ display: "flex", alignItems: "center", background: vColor, color: "#fff", borderRadius: 24, padding: "20px 44px 20px 32px" }}>
            <Glyph verdict={verdict} size={68} />
            <div style={{ display: "flex", marginLeft: 24, fontSize: 76, fontWeight: 800, textTransform: "uppercase", letterSpacing: 2 }}>{VERDICT_LABEL[verdict]}</div>
          </div>
        </div>
        {explanation ? <div style={{ display: "flex", marginTop: 44, fontSize: 40, lineHeight: 1.32, color: "#33332f" }}>{explanation}</div> : null}
        <div style={{ display: "flex", marginTop: 64, paddingTop: 32, borderTop: "3px solid #deddd6", fontSize: 38, fontWeight: 600, color: MUTED }}>
          {`Checagem ao vivo em ${host}`}
        </div>
      </div>
    ),
    { ...SIZE, headers: { "Cache-Control": "public, max-age=60, s-maxage=300, stale-while-revalidate=600" } },
  );
}
