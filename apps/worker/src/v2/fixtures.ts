// Auxiliares dos testes da v2 (falas sintéticas); não é um teste.
import { buildSpeakerMaps, type Candidate } from "@debate/shared";
import type { TurnSegment } from "./turns.ts";

export const CANDS: Candidate[] = [
  { id: "lula", name: "Lula", color: "#e5383b" },
  { id: "flavio", name: "Flávio", color: "#3a6df0" },
];
export const MAPS = buildSpeakerMaps([]);

export const words = (n: number) => Array.from({ length: n }, (_, i) => `palavra${i}`).join(" ");
let nextId = 1;
/** fala em segundos; `person` vai no speaker_override (vence qualquer mapa) */
export function seg(person: string | null, startS: number, endS: number, text = words(20), id = nextId++): TurnSegment {
  return { id, speaker_label: null, speaker_override: person, speaker_ai: null, start_ms: startS * 1000, end_ms: endS * 1000, text };
}
