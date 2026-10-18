"use client";

import { memo } from "react";
import { videoSeconds, type Candidate, type Claim, type Quality } from "@debate/shared";
import { fmtTime } from "@/lib/format";
import { claimPayload } from "@/lib/share";
import { ImageShareButton, ShareMenu, WhatsAppButton } from "./ShareMenu";
import { CandTag, IconChevron, IconExternal, IconRepeat, IconShare, IconWarn, TimeChip, VerdictSeal, candVars } from "./ui";

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Só abre links http(s): fontes vêm de um modelo e não devem virar javascript:. */
export function safeUrl(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export function isWorking(c: Claim): boolean {
  return c.status === "pending" || c.status === "checking";
}

function Sources({ claim }: { claim: Claim }) {
  const sources = claim.sources.filter((s) => safeUrl(s.url));
  if (sources.length === 0) return null;
  return (
    <details className="pv-sources">
      <summary>
        <IconChevron size={13} className="pv-chev" />
        Fontes ({sources.length})
      </summary>
      <ul>
        {sources.map((s, i) => (
          <li key={`${s.url}-${i}`}>
            <a href={safeUrl(s.url)!} target="_blank" rel="noopener noreferrer">
              <span>{s.title || hostOf(s.url)}</span>
              <IconExternal size={12} />
            </a>
            <small>{hostOf(s.url)}</small>
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * Compartilha uma checagem concluída (link /d/<slug>/c/<id>, com prévia própria): menu "Compartilhar"
 * (planilha nativa no celular), atalho do WhatsApp e, no toque, atalho da imagem para stories.
 */
export function ShareClaimButton({ claim, cand, className = "pv-claim-share" }: { claim: Claim; cand: Candidate; className?: string }) {
  const getPayload = () => claimPayload(claim, cand);
  return (
    <span className="pv-share-group">
      <ShareMenu getPayload={getPayload} image className={className} ariaLabel="Compartilhar esta checagem">
        <IconShare size={14} />
        <span>Compartilhar</span>
      </ShareMenu>
      <WhatsAppButton getPayload={getPayload} />
      <ImageShareButton getPayload={getPayload} />
    </span>
  );
}

/**
 * Cartão de checagem. `who` mostra o candidato no topo (lista de checagens, fora do turno).
 * `freshVerdict`: o veredito acabou de chegar (o selo entra com destaque).
 */
export const ClaimCard = memo(function ClaimCard({
  claim: c,
  cand,
  offset,
  originAvailable,
  freshVerdict,
  showWho,
  onSeekMs,
  onJump,
}: {
  claim: Claim;
  cand: Candidate;
  offset: number;
  originAvailable: boolean;
  freshVerdict: boolean;
  showWho: boolean;
  onSeekMs: (ms: number) => void;
  onJump: (claimId: number) => void;
}) {
  const time = fmtTime(videoSeconds(c.start_ms, { offset_s: offset }));
  const working = isWorking(c);
  const dup = c.duplicate_of != null && c.status === "done" && !!c.verdict;
  const verdictCls = c.status === "done" && c.verdict ? `pv-v-${c.verdict}` : working ? "is-working" : "is-error";

  return (
    <article
      id={`pv-claim-${c.id}`}
      className={`pv-claim pv-cv ${verdictCls} ${dup ? "is-dup" : ""}`}
      style={candVars(cand)}
      aria-label={`Checagem: ${c.quote}`}
    >
      <header className="pv-claim-top">
        {c.status === "done" && c.verdict && (
          <span className={freshVerdict ? "pv-seal-pop" : undefined}>
            <VerdictSeal verdict={c.verdict} size="sm" />
          </span>
        )}
        {working && (
          <span className="pv-checking" role="status">
            <span className="pv-pulse" aria-hidden="true" />
            Verificando
          </span>
        )}
        {dup && (
          <span className="pv-kind">
            <IconRepeat size={12} /> Repetição
          </span>
        )}
        {showWho && (
          <span className="pv-claim-who">
            <CandTag candidate={cand} />
          </span>
        )}
        <span className="pv-grow" />
        <TimeChip label={time} onClick={() => onSeekMs(c.start_ms)} quiet />
      </header>

      <blockquote className={`pv-quote ${dup ? "is-small" : ""}`}>“{c.quote}”</blockquote>

      {working && (
        <p className="pv-working-note">
          <span className="pv-skel" aria-hidden="true">
            <span />
          </span>
          <span className="sr-only">A IA está buscando fontes para esta afirmação.</span>
        </p>
      )}
      {c.status === "error" && <p className="pv-muted">Não foi possível verificar esta afirmação automaticamente.</p>}

      {dup ? (
        <p className="pv-dup-note">
          Afirmação já checada antes.{" "}
          {originAvailable && c.duplicate_of != null && (
            <button type="button" className="pv-link" onClick={() => onJump(c.duplicate_of!)}>
              Ver a checagem original
              <IconChevron size={12} />
            </button>
          )}
        </p>
      ) : (
        c.status === "done" &&
        c.verdict && (
          <>
            {c.explanation && <p className="pv-expl">{c.explanation}</p>}
            <footer className="pv-claim-foot">
              {c.sources.length > 0 ? <Sources claim={c} /> : <span className="pv-grow" />}
              {c.edited_by_editor && <span className="pv-edited">Revisado pela redação</span>}
              <ShareClaimButton claim={c} cand={cand} />
            </footer>
          </>
        )
      )}
    </article>
  );
});

/** Avaliação da IA de uma fala: uma linha de dados + justificativa expansível. */
export const Assessment = memo(function Assessment({ q }: { q: Quality }) {
  // Uma linha de texto (sem pílulas): só o que foge do normal ganha cor.
  const items: { label: string; value: string; flag: boolean }[] = [
    { label: q.answered_question ? "Respondeu à pergunta" : "Não respondeu à pergunta", value: "", flag: !q.answered_question },
    { label: "evasão", value: String(q.evasion), flag: q.evasion >= 6 },
  ];
  if (typeof q.substance === "number") items.push({ label: "substância", value: String(q.substance), flag: q.substance <= 3 });
  items.push({ label: "clareza", value: String(q.clarity), flag: q.clarity <= 3 });
  return (
    <details className="pv-assess">
      <summary>
        <span className="pv-assess-line">
          {items.map((p) => (
            <span key={p.label} className={`pv-meta-item ${p.flag ? "is-flag" : ""}`}>
              {p.label}
              {p.value && <b>{p.value}</b>}
            </span>
          ))}
          {q.personal_attack && (
            <span className="pv-meta-item is-attack">
              <IconWarn size={12} />
              ataque pessoal
            </span>
          )}
          <span className="sr-only">(notas de 0 a 10)</span>
        </span>
        <span className="pv-assess-more">
          por quê
          <IconChevron size={12} className="pv-chev" />
        </span>
      </summary>
      <div className="pv-assess-body">
        {q.question && (
          <p className="pv-question">
            <span>Pergunta</span> {q.question}
          </p>
        )}
        <p>{q.summary}</p>
      </div>
    </details>
  );
});
