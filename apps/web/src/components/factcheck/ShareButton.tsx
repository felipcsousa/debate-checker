"use client";

import { VERDICT_LABEL, type Verdict } from "@debate/shared";
import { clip, pageUrl, type SharePayload } from "@/lib/share";
import { ShareMenu } from "@/components/public/ShareMenu";
import { IconShare } from "@/components/public/ui";

/** Compartilhar a checagem: celular abre a planilha nativa; desktop, o menu com as redes e "Copiar link". */
export function ShareButton({ headline, verdict }: { headline: string; verdict: Verdict }) {
  const getPayload = (): SharePayload => {
    const label = VERDICT_LABEL[verdict].toUpperCase();
    return {
      title: `Checagem: ${label}`,
      text: `Checagem: ${label}. ${clip(headline, 170)} Veja:`,
      shortText: `${label}: ${clip(headline, 170)} Veja:`,
      url: pageUrl(),
    };
  };
  return (
    <ShareMenu getPayload={getPayload} className="fc-btn" ariaLabel="Compartilhar esta checagem" title="Compartilhar">
      <IconShare size={17} />
      <span>Compartilhar</span>
    </ShareMenu>
  );
}
