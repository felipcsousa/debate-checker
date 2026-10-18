import { notFound } from "next/navigation";
import { ImageResponse } from "next/og";
import { slugExists } from "@/lib/feed";
import { getBaseUrl, getShareDebate, hostOf, truncate } from "@/lib/share-server";

export const revalidate = 60;
export const alt = "Debate ao vivo com checagem de fatos";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [debate, base] = await Promise.all([getShareDebate(slug), getBaseUrl()]);
  // 404 só para slug inexistente; banco fora do ar (debate null) ainda gera a imagem genérica.
  if (!debate && !(await slugExists(slug))) notFound();
  const host = hostOf(base);
  const cands = (debate?.candidates ?? []).slice(0, 4);
  const nameSize = cands.length > 3 ? 44 : cands.length > 2 ? 54 : 70;
  const date = debate?.starts_at
    ? new Date(debate.starts_at).toLocaleDateString("pt-BR", { day: "numeric", month: "long", year: "numeric", timeZone: "America/Sao_Paulo" })
    : "";

  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", background: "#fbfaf6", color: "#1a1a1a", padding: "52px 64px", borderTop: "14px solid #1a1a1a" }}>
        <div style={{ display: "flex", alignItems: "center", fontSize: 28, fontWeight: 700, color: "#c62828", letterSpacing: 2, textTransform: "uppercase" }}>
          <div style={{ display: "flex", width: 18, height: 18, borderRadius: 9, background: "#c62828", marginRight: 14 }} />
          Debate ao vivo · checagem de fatos em tempo real
        </div>
        <div style={{ display: "flex", flexGrow: 1, alignItems: "center", justifyContent: "center" }}>
          {cands.length === 0 ? (
            <div style={{ display: "flex", fontSize: 64, fontWeight: 700 }}>{truncate(debate?.title ?? "Debate", 60)}</div>
          ) : (
            cands.map((c, i) => (
              <div key={c.id} style={{ display: "flex", alignItems: "center" }}>
                {i > 0 ? <div style={{ display: "flex", fontSize: 36, color: "#8a8a82", margin: "0 34px" }}>×</div> : null}
                <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
                  <div style={{ display: "flex", fontSize: nameSize, fontWeight: 800, color: c.color, fontFamily: "Georgia, 'Times New Roman', serif" }}>{truncate(c.name, 28)}</div>
                  <div style={{ display: "flex", width: "100%", height: 10, background: c.color, marginTop: 10 }} />
                </div>
              </div>
            ))
          )}
        </div>
        {cands.length > 0 ? (
          <div style={{ display: "flex", justifyContent: "center", fontSize: 32, color: "#33332f", textAlign: "center" }}>
            {truncate(debate?.title ?? "", 90)}
          </div>
        ) : null}
        <div style={{ display: "flex", justifyContent: "space-between", marginTop: 26, paddingTop: 16, borderTop: "2px solid #deddd6", fontSize: 24, color: "#5f5f5a" }}>
          <div style={{ display: "flex" }}>{date}</div>
          <div style={{ display: "flex" }}>{host}</div>
        </div>
      </div>
    ),
    size,
  );
}
