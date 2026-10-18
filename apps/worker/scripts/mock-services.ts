// Simula AssemblyAI (WebSocket v3) e OpenRouter (chat completions) localmente, SEM chaves,
// para testar o pipeline inteiro (captura → segmentos → análise → Postgres).
//   pnpm --filter worker mock     (porta 8787)
// e rode o worker com:
//   ASSEMBLYAI_API_KEY=x OPENROUTER_API_KEY=x MODEL_FAST=mock MODEL_FACTCHECK=mock \
//   ASSEMBLYAI_ENDPOINT=ws://localhost:8787/v3/ws OPENROUTER_BASE_URL=http://localhost:8787/api/v1 \
//   pnpm --filter worker run once -- --slug teste
import http from "node:http";
import { WebSocketServer } from "ws";

const PORT = Number(process.env.MOCK_PORT ?? 8787);
const WORDS = "o governo reduziu a inflação para quatro por cento ao ano segundo o IBGE e isso é fato conhecido.".split(" ");

const server = http.createServer((req, res) => {
  if (req.method === "POST" && req.url?.endsWith("/chat/completions")) {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const j = JSON.parse(body);
      const prompt: string = j.messages.map((m: any) => m.content).join("\n");
      let out: unknown;
      let annotations: unknown[] | undefined;
      if (prompt.includes("Quem é o rótulo")) out = { person: prompt.includes("[B]") && !prompt.includes("[A]]") ? "mediador" : "lula", reason: "mock" };
      else if (prompt.includes("Critérios (aplicados")) out = { score: "7.5", answered_question: true, clarity: 8, evasion: 2, personal_attack: false, summary: "Resposta direta (mock).", question: null };
      else if (prompt.includes("Extraia somente")) out = { claims: [{ sentence_index: 0, quote: "reduziu a inflação para quatro por cento", claim: "O governo reduziu a inflação anual para 4%.", duplicate_of: null }] };
      else {
        out = { verdict: "impreciso", explanation: "Mock: a inflação acumulada foi 4,5%.", sources: [{ title: "IBGE", url: "https://www.ibge.gov.br/inflacao" }, { title: "Inventada", url: "https://exemplo.invalid/x" }], confidence: 0.8 };
        annotations = [{ type: "url_citation", url_citation: { url: "https://www.ibge.gov.br/inflacao?utm_source=x", title: "IPCA - IBGE" } }];
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ model: "mock", choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(out), annotations } }] }));
    });
    return;
  }
  res.statusCode = 404;
  res.end();
});

const wss = new WebSocketServer({ server, path: "/v3/ws" });
wss.on("connection", (ws, req) => {
  console.log("[mock-aai] conexão", req.url);
  let bytes = 0;
  let turn = 0;
  let nextAt = 3000;
  ws.send(JSON.stringify({ type: "Begin", id: "mock", expires_at: 0, configuration: { model: "mock", speaker_labels: true } }));
  const emit = (final: boolean, fromMs: number, toMs: number, speaker: string) => {
    const n = WORDS.length;
    const step = (toMs - fromMs) / n;
    const words = WORDS.map((w, i) => ({
      text: i === n - 1 ? w : w, // última já termina com "."
      start: Math.round(fromMs + i * step),
      end: Math.round(fromMs + (i + 1) * step - 30),
      confidence: 0.9,
      word_is_final: final,
      ...(final ? { speaker } : {}),
    }));
    ws.send(JSON.stringify({ type: "Turn", turn_order: turn, end_of_turn: final, turn_is_formatted: final, transcript: words.map((w) => w.text).join(" "), words, ...(final ? { speaker_label: speaker } : {}) }));
  };
  ws.on("message", (data, isBinary) => {
    if (isBinary) {
      bytes += (data as Buffer).length;
      const ms = bytes / 32;
      if (ms >= nextAt) {
        const speaker = Math.floor(turn / 2) % 2 === 0 ? "A" : "B";
        emit(false, nextAt - 2500, nextAt - 500, speaker);
        emit(true, nextAt - 2500, nextAt - 500, speaker);
        turn++;
        nextAt += 3000;
      }
    } else if (JSON.parse(data.toString()).type === "Terminate") {
      ws.send(JSON.stringify({ type: "Termination", audio_duration_seconds: Math.round(bytes / 32000), session_duration_seconds: Math.round(bytes / 32000) }));
      ws.close();
    }
  });
});
server.listen(PORT, () => console.log(`[mock] ouvindo em :${PORT}`));
