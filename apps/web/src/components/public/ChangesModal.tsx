"use client";

import { useEffect, useMemo, useRef } from "react";
import { resolveSpeaker, videoSeconds, type Candidate, type Claim, type EvasionType, type Segment, type SpeakerMaps } from "@debate/shared";
import { fmtTime } from "@/lib/format";
import { METHOD_CHANGES, METRICS_V2, biggestDirectChanges, changedVerdicts, metricDelta, proposalsByCandidate, type CandidateScoreV2, type ProposalItem } from "@/lib/score-v2";
import type { CandidateScore } from "@/lib/score";
import type { V2State } from "@/lib/useV2";
import { CandTag, IconClose, TimeChip, VerdictSeal, candVars, fmtPct } from "./ui";

const EVASION_LABEL: Record<EvasionType, string> = {
  contra_ataque: "contra-ataque",
  adiamento: "adiamento",
  troca_de_tema: "troca de tema",
  generalidade: "generalidade",
};

/** “+8”, “−3” ou “0”, com o sinal de menos tipográfico. */
function fmtDelta(d: number | null): string {
  if (d == null) return "";
  const r = Math.round(d);
  return r > 0 ? `+${r}` : r < 0 ? `−${Math.abs(r)}` : "0";
}

function deltaClass(d: number | null): string {
  if (d == null) return "";
  const r = Math.round(d);
  return r > 0 ? "is-up" : r < 0 ? "is-down" : "";
}

/** “62 → 70 (+8)”: da v1 para a v2. Métrica que só existe na v2 aparece como “novo”. */
function Change({ from, to }: { from: number | null | undefined; to: number | null }) {
  const d = metricDelta(from, to);
  if (from == null && to == null) return <span className="pv-dim">—</span>;
  return (
    <span className="pv-chg">
      <span className="pv-dim">{from == null ? "—" : fmtPct(from)}</span>
      <span aria-hidden="true"> → </span>
      <span className="sr-only"> para </span>
      <b>{fmtPct(to)}</b>
      {d != null ? (
        <small className={`pv-delta ${deltaClass(d)}`}>
          <span className="sr-only">diferença de </span>
          {fmtDelta(d)}
        </small>
      ) : from == null && to != null ? (
        <small className="pv-delta">novo</small>
      ) : null}
    </span>
  );
}

function ProposalList({ items, offset, onSeekMs }: { items: ProposalItem[]; offset: number; onSeekMs: (ms: number) => void }) {
  return (
    <ul className="pv-chg-props">
      {items.map(({ proposal: p, turn }, i) => (
        <li key={`${turn.id}-${i}`}>
          <p>{typeof p.text === "string" ? p.text : ""}</p>
          <p className="pv-chg-meta">
            <b className="pv-tabular">{Math.round(Math.min(4, Math.max(0, Number(p.score) || 0)))} de 4</b>
            <span className="pv-chg-elems">
              {(
                [
                  [p.what, "o quê"],
                  [p.how_much, "quanto"],
                  [p.how, "como"],
                  [p.when, "prazo"],
                ] as const
              ).map(([on, label]) => (
                <span key={label} className={on ? "is-on" : "is-off"}>
                  <span className="sr-only">{on ? "tem " : "sem "}</span>
                  {label}
                </span>
              ))}
            </span>
            <TimeChip label={fmtTime(videoSeconds(turn.start_ms, { offset_s: offset }))} onClick={() => onSeekMs(turn.start_ms)} quiet />
          </p>
        </li>
      ))}
    </ul>
  );
}

/**
 * "O que mudou" da v1 para a v2: nota por candidato, os turnos em que "respostas diretas" mais mudou,
 * checagens que mudaram de veredito, propostas por concretude e o resumo do método.
 * `onSeekMs` e `onOpenClaim` fecham o modal e levam ao vídeo / ao cartão da checagem.
 */
export function ChangesModal({
  open,
  onClose,
  candidates,
  v2,
  scoresV1,
  scoresV2,
  segments,
  claims,
  speakerMaps,
  offset,
  onSeekMs,
  onOpenClaim,
}: {
  open: boolean;
  onClose: () => void;
  candidates: Candidate[];
  v2: V2State;
  scoresV1: CandidateScore[];
  scoresV2: CandidateScoreV2[] | null;
  segments: Segment[];
  claims: Claim[];
  speakerMaps: SpeakerMaps;
  offset: number;
  onSeekMs: (ms: number) => void;
  onOpenClaim: (claimId: number) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      opener.current = document.activeElement;
      try {
        d.showModal();
      } catch {
        d.setAttribute("open", "");
      }
    } else if (!open && d.open) {
      d.close();
    }
  }, [open]);

  const data = v2.data;
  // Só calcula com o modal aberto e os dados na mão.
  const view = useMemo(() => {
    if (!open || !data) return null;
    const segById = new Map(segments.map((s) => [s.id, s]));
    return {
      turns: biggestDirectChanges(data.turns, segments, 5),
      verdicts: changedVerdicts(claims, data.claim_reviews),
      proposals: proposalsByCandidate(candidates, data.turns, 5),
      whoOfClaim: (c: Claim) => {
        const seg = segById.get(c.segment_id);
        return seg ? candidates.find((x) => x.id === resolveSpeaker(seg, speakerMaps)) ?? null : null;
      },
    };
  }, [open, data, segments, claims, candidates, speakerMaps]);

  const candById = (id: string) => candidates.find((c) => c.id === id) ?? null;
  const v1By = new Map(scoresV1.map((s) => [s.candidate.id, s]));

  return (
    <dialog
      ref={ref}
      className="pv-modal pv-modal-wide"
      aria-labelledby="pv-chg-title"
      onClose={() => {
        onClose();
        (opener.current as HTMLElement | null)?.focus?.();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="pv-modal-box">
        <header>
          <h2 id="pv-chg-title">O que mudou na versão revisada</h2>
          <button type="button" className="pv-iconbtn" onClick={onClose} aria-label="Fechar">
            <IconClose size={18} />
          </button>
        </header>
        <div className="pv-modal-body">
          {!data || !scoresV2 || !view ? (
            <p className="pv-muted" role="status">
              {v2.status === "error"
                ? "Não foi possível carregar a versão revisada agora. Tente de novo em instantes."
                : v2.status === "unavailable"
                  ? "A versão revisada deste debate ainda não está disponível."
                  : "Carregando a versão revisada…"}
            </p>
          ) : (
            <>
              <p>
                A versão revisada é uma segunda leitura do mesmo debate, feita sobre as falas e as checagens que já existiam.
                Nada da versão ao vivo foi apagado: você pode alternar entre as duas a qualquer momento.
              </p>

              <section className="pv-chg-sec" aria-labelledby="pv-chg-h1">
                <h3 id="pv-chg-h1">Nota geral</h3>
                <div className="pv-chg-cands">
                  {scoresV2.map((s2) => {
                    const s1 = v1By.get(s2.candidate.id);
                    return (
                      <div key={s2.candidate.id} className="pv-chg-cand pv-cv" style={candVars(s2.candidate)}>
                        <span className="pv-chg-name">
                          <CandTag candidate={s2.candidate} />
                        </span>
                        <span className="pv-chg-big">
                          <Change from={s1?.overall} to={s2.overall} />
                        </span>
                      </div>
                    );
                  })}
                </div>
                <div className="pv-chg-scroll">
                  <table className="pv-how-table pv-chg-table">
                    <caption className="sr-only">Cada métrica na versão ao vivo e na revisada, por candidato</caption>
                    <thead>
                      <tr>
                        <th scope="col">Métrica</th>
                        {scoresV2.map((s) => (
                          <th key={s.candidate.id} scope="col">
                            {s.candidate.name}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {METRICS_V2.map((m) => (
                        <tr key={m.key}>
                          <th scope="row">{m.label}</th>
                          {scoresV2.map((s2) => {
                            const s1 = v1By.get(s2.candidate.id);
                            const from = m.key === "proposals" ? null : s1?.metrics[m.key]?.value;
                            return (
                              <td key={s2.candidate.id}>
                                <Change from={from} to={s2.metrics[m.key].value} />
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="pv-chg-sec" aria-labelledby="pv-chg-h2">
                <h3 id="pv-chg-h2">Respostas diretas: os turnos que mais mudaram</h3>
                {view.turns.length === 0 ? (
                  <p className="pv-muted">Nenhum turno com pergunta foi avaliado nas duas versões.</p>
                ) : (
                  <ol className="pv-chg-list">
                    {view.turns.map(({ turn, v1, v2: now }) => {
                      const cand = candById(turn.person);
                      const q = turn.quality;
                      // Campos do modelo: podem faltar ou vir fora do tipo.
                      const quote = typeof q.answer_quote === "string" ? q.answer_quote.trim() : "";
                      const evasionLabel = typeof q.evasion_type === "string" ? (EVASION_LABEL[q.evasion_type] ?? null) : null;
                      const evasion = typeof q.evasion === "number" && Number.isFinite(q.evasion) ? q.evasion : null;
                      return (
                        <li key={turn.id} className="pv-chg-item pv-cv" style={cand ? candVars(cand) : undefined}>
                          <p className="pv-chg-head">
                            {cand && (
                              <span className="pv-chg-name">
                                <CandTag candidate={cand} />
                              </span>
                            )}
                            <TimeChip label={fmtTime(videoSeconds(turn.start_ms, { offset_s: offset }))} onClick={() => onSeekMs(turn.start_ms)} quiet />
                            <span className="pv-grow" />
                            <Change from={v1} to={now} />
                          </p>
                          {typeof turn.question === "string" && turn.question && (
                            <p className="pv-question">
                              <span>Pergunta</span> {turn.question}
                            </p>
                          )}
                          <p className="pv-chg-meta">
                            {evasion != null && (
                              <span>
                                evasão <b>{evasion}</b>
                              </span>
                            )}
                            {evasionLabel && <span>{evasionLabel}</span>}
                          </p>
                          {quote ? (
                            <blockquote className="pv-chg-quote">“{quote}”</blockquote>
                          ) : (
                            <p className="pv-chg-none">Não respondeu.</p>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                )}
              </section>

              <section className="pv-chg-sec" aria-labelledby="pv-chg-h3">
                <h3 id="pv-chg-h3">Checagens que mudaram de veredito</h3>
                {view.verdicts.length === 0 ? (
                  <p className="pv-muted">Nenhuma checagem mudou de veredito na revisão.</p>
                ) : (
                  <ul className="pv-chg-list">
                    {view.verdicts.map(({ claim, review }) => {
                      const cand = view.whoOfClaim(claim);
                      return (
                        <li key={claim.id} className="pv-chg-item pv-cv" style={cand ? candVars(cand) : undefined}>
                          <p className="pv-chg-head">
                            {cand && (
                              <span className="pv-chg-name">
                                <CandTag candidate={cand} />
                              </span>
                            )}
                            <span className="pv-chg-verdicts">
                              <VerdictSeal verdict={claim.verdict!} size="sm" />
                              <span aria-hidden="true">→</span>
                              <span className="sr-only">passou para</span>
                              <VerdictSeal verdict={review.verdict} size="sm" />
                            </span>
                          </p>
                          <blockquote className="pv-chg-quote">“{claim.quote}”</blockquote>
                          {typeof review.reason === "string" && review.reason && <p className="pv-chg-reason">{review.reason}</p>}
                          <p className="pv-chg-meta">
                            <button type="button" className="pv-link" onClick={() => onOpenClaim(claim.id)}>
                              Ver a checagem
                            </button>
                          </p>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <section className="pv-chg-sec" aria-labelledby="pv-chg-h4">
                <h3 id="pv-chg-h4">Propostas</h3>
                <p className="pv-muted">
                  Cada proposta ganha de 0 a 4 pontos: o quê, quanto ou meta, como (ou de onde vem o dinheiro) e prazo.
                </p>
                {view.proposals.map(({ candidate, total, concrete, vague }) => (
                  <div key={candidate.id} className="pv-chg-props-cand pv-cv" style={candVars(candidate)}>
                    <h4 className="pv-chg-name">
                      <CandTag candidate={candidate} />
                      <small>{total === 1 ? "1 proposta" : `${total} propostas`}</small>
                    </h4>
                    {total === 0 ? (
                      <p className="pv-muted">Nenhuma proposta identificada.</p>
                    ) : (
                      <>
                        <p className="pv-chg-sub">{vague.length > 0 ? "Mais concretas" : "Propostas"}</p>
                        <ProposalList items={concrete} offset={offset} onSeekMs={onSeekMs} />
                        {vague.length > 0 && (
                          <>
                            <p className="pv-chg-sub">Mais vagas</p>
                            <ProposalList items={vague} offset={offset} onSeekMs={onSeekMs} />
                          </>
                        )}
                      </>
                    )}
                  </div>
                ))}
              </section>

              <section className="pv-chg-sec" aria-labelledby="pv-chg-h5">
                <h3 id="pv-chg-h5">O que mudou no método</h3>
                <ol className="pv-chg-method">
                  {METHOD_CHANGES.map((m) => (
                    <li key={m.title}>
                      <b>{m.title}</b>
                      <span>{m.body}</span>
                    </li>
                  ))}
                </ol>
              </section>
            </>
          )}
        </div>
      </div>
    </dialog>
  );
}
