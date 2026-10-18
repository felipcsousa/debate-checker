// Simula a atribuição de falante por segmento sobre um debate já gravado, em sequência (como no ao vivo,
// com o contexto das atribuições anteriores), SEM gravar nada no banco.
// Uso: set -a; . ./.env; set +a; pnpm --filter worker exec tsx scripts/try-speaker.ts [slug]
import { resolveSpeaker } from "@debate/shared";
import * as db from "../src/db.ts";
import { SPEAKER_MAP_MIN_CONFIDENCE, attributeSegment, personName } from "../src/analysis.ts";

const slug = process.argv[2] ?? "teste-band-2022";
const debate = await db.getDebateBySlug(slug);
if (!debate) throw new Error(`debate ${slug} não encontrado`);
const r = await db.getPool().query<db.SegmentRow>(
  `SELECT id, debate_id, speaker_label, speaker_override, speaker_ai, speaker_ai_reason, start_ms, end_ms, text, sentences, quality, analysis_status
     FROM segments WHERE debate_id = $1 ORDER BY start_ms, id`,
  [debate.id],
);
const segs = r.rows.map((s) => ({ ...s, speaker_ai: null as string | null })); // ignora o que já estiver gravado
const { map: realMap, editorLabels } = await db.getSpeakerMaps(debate.id);
const editorMap = new Map([...realMap].filter(([l]) => editorLabels.has(l)));
const simMap = new Map(editorMap); // mapa simulado: parte só das linhas do editor e vai sendo preenchido como no worker
const simMaps = { map: simMap, editorLabels };
const counts = new Map<string, Map<string, number>>(); // rótulo → pessoa → nº

console.log(`debate ${slug}: ${segs.length} segmentos; candidatos: ${debate.candidates.map((c) => c.id).join(", ")}`);
console.log("id | rótulo | atribuído | prob/conf | via e motivo | início do texto  (mapa do rótulo no banco: " + ([...realMap].map(([l, p]) => `${l}→${p}`).join(" ") || "vazio") + ")");

for (let i = 0; i < segs.length; i++) {
  const seg = segs[i]!;
  const words = seg.text.trim().split(/\s+/).length;
  const label = seg.speaker_label;
  let line: string;
  if (seg.speaker_override) {
    line = `override=${seg.speaker_override}`;
  } else if (words < 6 || (label && editorLabels.has(label))) {
    line = words < 6 ? "(curto, não atribui)" : `(rótulo do editor → ${realMap.get(label!)})`;
  } else {
    const ctx = segs.slice(Math.max(0, i - 8), i).map((p) => ({
      label: p.speaker_label,
      person: resolveSpeaker(p, simMaps),
      text: p.text,
    }));
    const lc = [...(label ? counts.get(label) ?? [] : [])].map(([person, n]) => ({ person, n })).sort((a, b) => b.n - a.n);
    try {
      const d = await attributeSegment({ candidates: debate.candidates, label, labelCounts: lc, context: ctx, text: seg.text });
      seg.speaker_ai = d.person;
      if (d.person && label) {
        const m = counts.get(label) ?? new Map<string, number>();
        m.set(d.person, (m.get(d.person) ?? 0) + 1);
        counts.set(label, m);
        if (d.confidence >= SPEAKER_MAP_MIN_CONFIDENCE && !simMap.has(label)) simMap.set(label, d.person);
      }
      line = `${d.person ?? "incerto"} | ${d.confidence.toFixed(2)} | ${d.via} ${d.reason}`;
    } catch (e) {
      line = `ERRO ${(e as Error).message}`;
    }
  }
  const who = personName(resolveSpeaker(seg, simMaps), label, debate.candidates);
  const [pers, conf, via] = line.split(" | ");
  console.log(`${seg.id} | ${label ?? "-"} | ${pers} | ${conf ?? ""} | ${(via ?? "").slice(0, 60)} | ${seg.text.replace(/\s+/g, " ").slice(0, 60)}  => ${who}`);
}
await db.closePool();
