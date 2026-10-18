import { VERDICT_LABEL, type DebateStatus, type Verdict } from "@debate/shared";
import { STATUS_LABEL, VERDICT_GLYPH } from "@/lib/format";

export function StatusBadge({ status }: { status: DebateStatus }) {
  return (
    <span className={`status status-${status}`}>
      {status === "live" && <span className="dot-live" aria-hidden="true" />}
      {status === "live" ? "AO VIVO" : STATUS_LABEL[status]}
    </span>
  );
}

export function VerdictBadge({ verdict }: { verdict: Verdict }) {
  return (
    <span className={`verdict v-${verdict}`}>
      <span className="verdict-glyph" aria-hidden="true">
        {VERDICT_GLYPH[verdict]}
      </span>
      {VERDICT_LABEL[verdict]}
    </span>
  );
}

export function PersonTag({ name, color }: { name: string | null; color: string | null }) {
  return (
    <span className="person">
      <span className="swatch" style={{ background: color ?? "transparent" }} aria-hidden="true" />
      <span className={name ? "" : "muted"}>{name ?? "Falante não identificado"}</span>
    </span>
  );
}

export function TimeButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="timebtn" onClick={onClick} aria-label={`Ir para ${label} no vídeo`}>
      <span aria-hidden="true">▶</span> {label}
    </button>
  );
}

export const AI_NOTICE =
  "Transcrição, notas e checagens geradas automaticamente por inteligência artificial. Podem conter erros. Confira as fontes.";
