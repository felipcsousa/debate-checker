// Rótulos de falante por sessão do diarizador. Cada sessão WebSocket do AssemblyAI recomeça em A, B...
// Para não misturar o speaker_map: 1ª sessão = rótulo puro ("A"); a partir da 2ª, "2:A", "3:A"...

export function prefixSpeaker(label: string | null | undefined, sessionNo: number): string | null {
  if (label == null || label === "") return null;
  return sessionNo <= 1 ? label : `${sessionNo}:${label}`;
}

/** Número de sessão de um rótulo já gravado ("B" → 1, "3:A" → 3). */
export function sessionOfLabel(label: string): number {
  const m = /^(\d+):/.exec(label);
  return m ? Math.max(1, Number(m[1])) : 1;
}

/**
 * Sessão inicial desta execução. Sem segmentos → 1. Com segmentos (retomada/restart) → uma sessão
 * nova, acima de qualquer sessão já usada nos rótulos existentes.
 */
export function nextSessionNo(existingLabels: (string | null | undefined)[], hasSegments: boolean): number {
  if (!hasSegments) return 1;
  let max = 1;
  for (const l of existingLabels) if (l) max = Math.max(max, sessionOfLabel(l));
  return max + 1;
}
