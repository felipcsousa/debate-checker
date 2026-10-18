// Compara modelos de checagem (mesmo prompt/validação do worker). Uso: tsx scripts/compare-factcheck.ts modeloA modeloB
import { chatJson } from "../src/llm.ts";
import { factcheckPrompt } from "../src/prompts.ts";
import { factSchema, reconcileSources } from "../src/analysis.ts";

const CLAIMS: [string, string, string][] = [
  ["Lula", "Lula afirmou que, em seus governos (2003–2010), o salário mínimo teve aumento real acima de 70%.", "o salário mínimo teve aumento real de mais de 70% no meu governo"],
  ["Bolsonaro", "Bolsonaro afirmou que o Auxílio Brasil pagava R$ 600 por família em outubro de 2022.", "hoje o Auxílio Brasil é de 600 reais"],
  ["Lula", "Lula afirmou que o Brasil saiu do Mapa da Fome da ONU em 2014.", "nós tiramos o Brasil do Mapa da Fome em 2014"],
  ["Bolsonaro", "Bolsonaro afirmou que o Brasil teve inflação menor que os Estados Unidos em 2022.", "nossa inflação está menor que a dos Estados Unidos"],
];
const models = process.argv.slice(2);
for (const [who, claim, quote] of CLAIMS) {
  console.log(`\n=== ${claim}`);
  await Promise.all(models.map(async (model) => {
    const t = Date.now();
    try {
      const { data, citations } = await chatJson(factSchema, { model, messages: factcheckPrompt(who, claim, quote), webSearch: { maxResults: 5 }, temperature: 0.1, timeoutMs: 90_000, retries: 1, label: model });
      const src = reconcileSources(data.sources, citations);
      console.log(`- ${model} [${((Date.now() - t) / 1000).toFixed(1)}s] ${data.verdict} (conf ${data.confidence}) fontes=${src.length} cit=${citations.length}\n    ${data.explanation.replace(/\s+/g, " ").slice(0, 260)}\n    ${src.slice(0, 3).map((s) => s.url).join(" | ")}`);
    } catch (e) {
      console.log(`- ${model} [${((Date.now() - t) / 1000).toFixed(1)}s] ERRO: ${(e as Error).message.slice(0, 200)}`);
    }
  }));
}
