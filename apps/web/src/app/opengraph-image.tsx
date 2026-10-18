import { ImageResponse } from "next/og";
import { VERDICT_LABEL, type Verdict } from "@debate/shared";
import { OG_VERDICT_COLOR, getBaseUrl, hostOf } from "@/lib/share-server";

// Cartão padrão do site (home e qualquer página sem cartão próprio). Neutro de propósito:
// sem foto nem cor de candidato, para que LinkedIn/WhatsApp não peguem a primeira foto da página.
export const revalidate = 3600;
export const alt = "Checagem ao vivo de debates";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const INK = "#1a1a1a";
const MUTED = "#5f5f5a";
const PAPER = "#fbfaf6";
const SEALS: Verdict[] = ["verdadeiro", "impreciso", "enganoso", "falso"];

export default async function Image() {
  const host = hostOf(await getBaseUrl());
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", background: PAPER, color: INK, padding: "64px 72px", borderTop: `14px solid ${INK}` }}>
        <div style={{ display: "flex", fontSize: 28, color: MUTED, letterSpacing: 1, textTransform: "uppercase" }}>Debates 2026</div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", fontFamily: "Georgia, 'Times New Roman', serif", fontSize: 80, fontWeight: 700, lineHeight: 1.05 }}>Checagem de fatos ao vivo</div>
          <div style={{ display: "flex", marginTop: 22, fontSize: 34, lineHeight: 1.3, color: "#33332f" }}>
            Transcrição, placar e checagem de cada frase dos debates presidenciais.
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex" }}>
            {SEALS.map((v) => (
              <div key={v} style={{ display: "flex", background: OG_VERDICT_COLOR[v], color: "#fff", borderRadius: 12, padding: "8px 18px", marginRight: 12, fontSize: 24, fontWeight: 800, textTransform: "uppercase", letterSpacing: 0.5 }}>
                {VERDICT_LABEL[v]}
              </div>
            ))}
          </div>
          <div style={{ display: "flex", fontSize: 28, fontWeight: 700 }}>{host}</div>
        </div>
      </div>
    ),
    size,
  );
}
