/** Utilidades de cor para os candidatos (contraste WCAG). Tudo tolerante a entrada inválida. */

export function parseHex(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex(r: number, g: number, b: number): string {
  const h = (v: number) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}

function lin(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function luminance(rgb: [number, number, number]): number {
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
}

export function contrast(a: [number, number, number], b: [number, number, number]): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const WHITE: [number, number, number] = [255, 255, 255];
const BLACK: [number, number, number] = [10, 11, 13];

/**
 * Texto sobre uma superfície na cor do candidato. Branco quando passa no limite
 * (3:1 para texto grande/negrito, 4.5:1 para texto pequeno); senão o de maior contraste.
 */
export function onColor(hex: string, large = false): string {
  const rgb = parseHex(hex);
  if (!rgb) return "#ffffff";
  const limit = large ? 3 : 4.5;
  if (contrast(rgb, WHITE) >= limit) return "#ffffff";
  return contrast(rgb, BLACK) >= contrast(rgb, WHITE) ? "#0a0b0d" : "#ffffff";
}

/**
 * Versão da cor legível como TEXTO sobre o fundo escuro (clareia até 4.5:1).
 * As superfícies continuam usando a cor original.
 */
export function readableOnDark(hex: string, bg = "#0b0c0e", min = 4.5): string {
  const rgb = parseHex(hex);
  const bgRgb = parseHex(bg);
  if (!rgb || !bgRgb) return "#ece9e2";
  let cur = rgb;
  for (let i = 0; i < 20 && contrast(cur, bgRgb) < min; i++) {
    cur = [cur[0] + (255 - cur[0]) * 0.12, cur[1] + (255 - cur[1]) * 0.12, cur[2] + (255 - cur[2]) * 0.12];
  }
  return toHex(cur[0], cur[1], cur[2]);
}

/**
 * Versão da cor legível como TEXTO sobre um fundo qualquer: escurece sobre fundo claro,
 * clareia sobre fundo escuro, até atingir o contraste mínimo (padrão 4.5:1).
 */
export function readableOn(hex: string, bg: string, min = 4.5): string {
  const rgb = parseHex(hex);
  const bgRgb = parseHex(bg);
  if (!rgb || !bgRgb) return luminanceOf(bg) > 0.5 ? "#141414" : "#ececea";
  const target = luminance(bgRgb) > 0.4 ? 0 : 255;
  let cur = rgb;
  for (let i = 0; i < 24 && contrast(cur, bgRgb) < min; i++) {
    cur = [cur[0] + (target - cur[0]) * 0.1, cur[1] + (target - cur[1]) * 0.1, cur[2] + (target - cur[2]) * 0.1];
  }
  return toHex(cur[0], cur[1], cur[2]);
}

function luminanceOf(hex: string): number {
  const rgb = parseHex(hex);
  return rgb ? luminance(rgb) : 1;
}

/** Iniciais para o avatar (até 2 letras). */
export function initials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter((p) => p.length > 0 && !/^(d[aeo]s?|e)$/i.test(p));
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
