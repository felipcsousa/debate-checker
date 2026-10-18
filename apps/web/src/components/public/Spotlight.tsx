"use client";

import { memo, useEffect, useRef, useState } from "react";
import { VERDICT_LABEL, videoSeconds, type Candidate } from "@debate/shared";
import { fmtTime } from "@/lib/format";
import { fmtPace } from "@/lib/pace";
import type { ClaimItem } from "@/lib/live";
import { ShareClaimButton } from "./Cards";
import { CandTag, IconChevron, TimeChip, VerdictSeal, candVars } from "./ui";

/**
 * Última checagem concluída, em destaque no topo da coluna ao vivo. Quando chega um
 * veredito novo, o cartão entra com destaque e o anúncio vai para leitores de tela.
 */
export const Spotlight = memo(function Spotlight({
  item,
  loaded,
  working,
  paceMs,
  candidates,
  offset,
  onSeekMs,
  onOpen,
}: {
  item: ClaimItem | null;
  loaded: boolean;
  /** afirmações ainda em verificação */
  working: number;
  /** mediana do tempo da fala ao veredito (ms); null = ainda sem amostras */
  paceMs: number | null;
  candidates: Candidate[];
  offset: number;
  onSeekMs: (ms: number) => void;
  onOpen: (claimId: number) => void;
}) {
  const firstId = useRef<number | null | undefined>(undefined);
  const [announce, setAnnounce] = useState("");
  const id = item?.claim.id ?? null;

  useEffect(() => {
    if (!loaded) return;
    if (firstId.current === undefined) {
      firstId.current = id; // o que já estava na carga não é anunciado
      return;
    }
    if (id == null || !item?.claim.verdict) return;
    const c = candidates[item.cand];
    setAnnounce(`Nova checagem: ${VERDICT_LABEL[item.claim.verdict]}. ${c?.name ?? ""}: ${item.claim.quote}`);
    // Depende só do id (e da carga): anuncia uma vez por checagem nova.
  }, [id, loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  const pace =
    paceMs != null ? (
      <p className="pv-spot-pace" title="Mediana das últimas 10 checagens, contada a partir da transcrição da fala">
        <span aria-hidden="true">⏱ </span>Checagens saindo em {fmtPace(paceMs)} após a fala
      </p>
    ) : null;

  const fresh = firstId.current !== undefined && id != null && id !== firstId.current;

  if (!item) {
    return (
      <>
        {working > 0 && (
          <div className="pv-spot is-waiting" role="status">
            <span className="pv-pulse" aria-hidden="true" />
            IA verificando {working === 1 ? "1 afirmação" : `${working} afirmações`}…
          </div>
        )}
        {pace}
        <p className="sr-only" aria-live="polite">
          {announce}
        </p>
      </>
    );
  }

  const c = item.claim;
  const cand = candidates[item.cand];
  return (
    <>
      <article key={c.id} className={`pv-spot pv-cv pv-v-${c.verdict} ${fresh ? "is-fresh" : ""}`} style={cand ? candVars(cand) : undefined} aria-label="Última checagem">
        <header className="pv-spot-top">
          <span className="pv-spot-eyebrow">Última checagem</span>
          <span className="pv-grow" />
          {working > 0 && (
            <span className="pv-spot-working">
              <span className="pv-pulse" aria-hidden="true" />+{working} em verificação
            </span>
          )}
        </header>
        <div className="pv-spot-body">
          <div className="pv-spot-main">
            <p className="pv-spot-who">
              {c.verdict && <VerdictSeal verdict={c.verdict} size="sm" />}
              <CandTag candidate={cand} />
              <span className="pv-grow" />
              <TimeChip label={fmtTime(videoSeconds(c.start_ms, { offset_s: offset }))} onClick={() => onSeekMs(c.start_ms)} quiet />
            </p>
            <blockquote className="pv-spot-quote">“{c.quote}”</blockquote>
            {c.explanation && <p className="pv-spot-expl">{c.explanation}</p>}
            <div className="pv-spot-actions">
              <button type="button" className="pv-link pv-spot-open" onClick={() => onOpen(c.id)}>
                Ver checagem e fontes
                <IconChevron size={12} />
              </button>
              {cand && <ShareClaimButton claim={c} cand={cand} />}
            </div>
          </div>
        </div>
      </article>
      {pace}
      <p className="sr-only" aria-live="polite">
        {announce}
      </p>
    </>
  );
});
