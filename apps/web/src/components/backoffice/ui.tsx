"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { VERDICTS, VERDICT_LABEL, type Verdict } from "@debate/shared";
import { VERDICT_GLYPH } from "@/lib/format";

/** "5 min", "3 h", "2 d": idade curta para cartões. */
export function fmtAge(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "—";
  const s = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return "agora";
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  return `${Math.floor(s / 86400)} d`;
}

export function fmtDuration(totalSeconds: number | null): string {
  // Negativo só sai de horários inconsistentes (publicada antes da captura): não há duração a mostrar.
  if (totalSeconds == null || totalSeconds < 0) return "—";
  const s = Math.round(totalSeconds);
  if (s < 90) return `${s} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  if (s < 172800) return `${(s / 3600).toFixed(1).replace(".", ",")} h`;
  return `${(s / 86400).toFixed(1).replace(".", ",")} d`;
}

export function fmtCompact(n: number): string {
  return new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function VerdictPill({ verdict, extra }: { verdict: Verdict | null; extra?: string }) {
  if (!verdict) return <span className="tag muted">sem veredito</span>;
  return (
    <span className={`verdict v-${verdict}`}>
      <span className="verdict-glyph" aria-hidden="true">
        {VERDICT_GLYPH[verdict]}
      </span>
      {VERDICT_LABEL[verdict]}
      {extra ? ` · ${extra}` : ""}
    </span>
  );
}

export { VERDICTS };

export type ToastState = { msg: string; kind: "ok" | "err" } | null;

/** Aviso passageiro no rodapé, como o do editor de debates. */
export function useToast(): [ReactNode, (msg: string, kind?: "ok" | "err") => void] {
  const [toast, setToast] = useState<ToastState>(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.kind === "err" ? 6000 : 3500);
    return () => clearTimeout(t);
  }, [toast]);
  const show = useCallback((msg: string, kind: "ok" | "err" = "ok") => setToast({ msg, kind }), []);
  const node = (
    <div aria-live="polite" className="toast-region">
      {toast && <div className={`toast ${toast.kind === "err" ? "err" : ""}`}>{toast.msg}</div>}
    </div>
  );
  return [node, show];
}

/** Caixa de diálogo nativa pedindo um texto (motivo, nota). Confirma só com texto, se `required`. */
export function PromptDialog({
  title,
  label,
  hint,
  confirmLabel,
  required = true,
  maxLength = 500,
  danger,
  onConfirm,
  onCancel,
}: {
  title: string;
  label: string;
  hint?: string;
  confirmLabel: string;
  required?: boolean;
  maxLength?: number;
  danger?: boolean;
  onConfirm: (text: string) => void | Promise<void>;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  const ok = !required || text.trim().length > 0;
  return (
    <dialog ref={ref} className="bo-dialog" onClose={onCancel} onCancel={onCancel}>
      <form
        method="dialog"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!ok || busy) return;
          setBusy(true);
          await onConfirm(text.trim());
          setBusy(false);
        }}
        className="form"
      >
        <h2 className="h3">{title}</h2>
        <label className="field">
          <span>{label}</span>
          <textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={maxLength} rows={4} autoFocus required={required} />
          <small>{hint ?? `${text.length}/${maxLength}`}</small>
        </label>
        <div className="btn-row wrap">
          <button type="button" className="btn" onClick={onCancel}>
            Cancelar
          </button>
          <button className={`btn ${danger ? "danger" : "primary"}`} disabled={!ok || busy}>
            {busy ? "Enviando…" : confirmLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** Aviso sonoro curto para checagem urgente. Silencioso se o navegador ainda não liberou áudio. */
export function beep() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = 740;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.4);
    osc.onended = () => void ctx.close();
  } catch {
    /* sem áudio */
  }
}
