"use client";

import { memo } from "react";
import { VERDICT_LABEL, type Candidate } from "@debate/shared";
import type { ClaimItem } from "@/lib/live";
import { CandTag, VerdictSeal, candVars } from "./ui";

/**
 * Modo TV: a última checagem concluída numa linha só (candidato, trecho da fala e veredito).
 * Mesmo item do Spotlight; não é clicável, a tela é para ler à distância.
 */
export const TvTicker = memo(function TvTicker({ item, candidates }: { item: ClaimItem | null; candidates: Candidate[] }) {
  const c = item?.claim;
  if (!item || !c?.verdict) {
    return (
      <div className="pv-tvticker is-empty" role="status">
        <span className="pv-tvticker-wait">Aguardando a primeira checagem</span>
      </div>
    );
  }
  const cand = candidates[item.cand];
  return (
    <div className={`pv-tvticker pv-cv pv-v-${c.verdict}`} style={cand ? candVars(cand) : undefined} role="status" aria-label={`Última checagem: ${VERDICT_LABEL[c.verdict]}`}>
      <span className="pv-tvticker-who">
        <CandTag candidate={cand} />
      </span>
      <q key={c.id} className="pv-tvticker-quote">
        {c.quote}
      </q>
      <VerdictSeal verdict={c.verdict} />
    </div>
  );
});
