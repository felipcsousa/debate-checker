import type { ChatMessage } from "./chat";

/* Puro (sem Redis): entra no bundle do cliente. Só o tipo vem de lib/chat.ts. */

type Pix = NonNullable<ChatMessage["pix"]>;
export type PixMessage = ChatMessage & { pix: Pix };

const MIN = 60_000;

/** Página de apoio no LivePix (o QR em public/livepix-qr.svg aponta para ela). */
export const LIVEPIX_URL = "https://livepix.gg/debatescc";
export const LIVEPIX_LABEL = LIVEPIX_URL.replace(/^https?:\/\//, "");
/** Regras do LivePix: valor mínimo (centavos) e tamanho da mensagem. */
export const PIX_MIN_CENTS = 100;
export const PIX_TEXT_MAX = 32;

export interface PixTier {
  /** centavos, inclusive */
  min: number;
  /** centavos, inclusive; null = sem teto */
  max: number | null;
  holdMs: number;
}

/** Fonte única das faixas (a partir de quantos centavos → minutos em destaque). */
const STEPS: readonly (readonly [number, number])[] = [
  [PIX_MIN_CENTS, 1],
  [500, 2],
  [1000, 3],
  [2000, 4],
  [5000, 5],
];

/** Faixas para a UI listar ("R$ 1 a 4,99 · 1 min"), na ordem crescente. */
export const PIX_TIERS: readonly PixTier[] = STEPS.map(([min, minutes], i) => ({
  min,
  max: i + 1 < STEPS.length ? STEPS[i + 1][0] - 1 : null,
  holdMs: minutes * MIN,
}));

/** Tempo em destaque (modelo Super Chat): quanto maior o apoio, mais tempo ele demora a apagar. Abaixo do mínimo vale a 1ª faixa. */
export function pixHoldMs(amountCents: number): number {
  for (let i = PIX_TIERS.length - 1; i > 0; i--) if (amountCents >= PIX_TIERS[i].min) return PIX_TIERS[i].holdMs;
  return PIX_TIERS[0].holdMs;
}

/** Centavos → "1" ou "4,99" (sem "R$"; inteiro sem casas). */
function brl(cents: number): string {
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2).replace(".", ",");
}

/** "R$ 1 a 4,99" / "R$ 50 ou mais". */
export function pixTierRange(t: PixTier): string {
  return t.max === null ? `R$ ${brl(t.min)} ou mais` : `R$ ${brl(t.min)} a ${brl(t.max)}`;
}

/** "1 min" */
export function pixTierHold(t: PixTier): string {
  return `${Math.round(t.holdMs / MIN)} min`;
}

/** Fim do destaque (ms epoch). */
export function pixEndsAt(m: PixMessage): number {
  return m.at + pixHoldMs(m.pix.amount);
}

/** Apoios ainda em destaque, mais recentes primeiro (empate: id maior primeiro). */
export function activePix(messages: readonly ChatMessage[], now: number): PixMessage[] {
  return messages
    .filter((m): m is PixMessage => !!m.pix && pixEndsAt(m as PixMessage) > now)
    .sort((a, b) => b.at - a.at || b.id - a.id);
}

/** Tempo do destaque e quanto dele já passou, para a animação CSS (delay negativo = já decorrido). */
export function pixTiming(m: PixMessage, now: number): { hold: number; ago: number } {
  const hold = pixHoldMs(m.pix.amount);
  // relógio do aparelho atrás do servidor: conta como recém-chegado
  return { hold, ago: Math.min(hold, Math.max(0, now - m.at)) };
}

/** Valor Pix em centavos → "R$ 10,00" (moeda desconhecida cai em BRL). */
export function formatPix(pix: { amount: number; currency: string }): string {
  const value = pix.amount / 100;
  try {
    return new Intl.NumberFormat("pt-BR", { style: "currency", currency: pix.currency }).format(value);
  } catch {
    return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);
  }
}
