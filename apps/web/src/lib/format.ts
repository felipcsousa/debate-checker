import { BREAK, JOURNALIST, MEDIATOR, OTHER, VOTER, VERDICTS, type Candidate, type DebateStatus, type Verdict } from "@debate/shared";

/** mm:ss ou h:mm:ss. */
export function fmtTime(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

export function personName(person: string | null, candidates: Candidate[]): string | null {
  if (!person) return null;
  if (person === MEDIATOR) return "Mediador";
  if (person === JOURNALIST) return "Jornalista";
  if (person === VOTER) return "Eleitor";
  if (person === OTHER) return "Outro";
  if (person === BREAK) return "Intervalo";
  return candidates.find((c) => c.id === person)?.name ?? person;
}

export function personColor(person: string | null, candidates: Candidate[]): string | null {
  if (!person) return null;
  return candidates.find((c) => c.id === person)?.color ?? null;
}

export const STATUS_LABEL: Record<DebateStatus, string> = {
  idle: "Aguardando início",
  live: "Ao vivo",
  stopping: "Encerrando",
  ended: "Encerrado",
};

export const VERDICT_GLYPH: Record<Verdict, string> = {
  verdadeiro: "✓",
  falso: "✕",
  impreciso: "≈",
  enganoso: "!",
  sem_dados: "?",
};

/** VERDICTS numa ordem de exibição; o Record obriga a posicionar todo veredito novo. */
export function orderVerdicts(rank: Record<Verdict, number>): readonly Verdict[] {
  return [...VERDICTS].sort((a, b) => rank[a] - rank[b]);
}

/** Ordem de exibição: do mais ao menos confiável. */
export const VERDICT_ORDER = orderVerdicts({ verdadeiro: 0, impreciso: 1, enganoso: 2, falso: 3, sem_dados: 4 });

export const VERDICT_HELP: Record<Verdict, string> = {
  verdadeiro: "O dado confere com fontes confiáveis.",
  impreciso: "Há base, mas números, datas ou contexto estão errados ou incompletos.",
  enganoso: "O dado é real, mas apresentado de forma que leva a uma conclusão equivocada.",
  falso: "Contradiz o que mostram as fontes confiáveis.",
  sem_dados: "Não foi possível encontrar fonte confiável para confirmar ou negar.",
};

export function slugify(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
}

export function fmtScore(n: number): string {
  return n.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}
