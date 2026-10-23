import type { CSSProperties } from "react";
import type { Candidate } from "@debate/shared";
import { onColor, readableOn } from "@/lib/color";

// Mesmos fundos de referência de candVars (components/public/ui, que é "use client" e não roda no servidor).
const BG_LIGHT = "#f4f3ee";
const BG_DARK = "#1b1b19";

/** Variáveis de cor de um candidato para componentes de servidor (idêntico a candVars de public/ui). */
export function candStyle(c: Candidate): CSSProperties {
  return {
    "--cand": c.color,
    "--cand-on": onColor(c.color, true),
    "--cand-l": readableOn(c.color, BG_LIGHT, 5),
    "--cand-d": readableOn(c.color, BG_DARK, 5),
  } as CSSProperties;
}
