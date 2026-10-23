# Análise v2 — especificação técnica

A v2 é uma **segunda leitura do mesmo debate**, calculada por cima das falas já transcritas
(`segments`) e das checagens já feitas (`claims`). Nada da v1 é alterado: a v1 continua em
`segments.quality` e `claims`; a v2 mora em `turns` e `claim_reviews` (ver `db/schema.sql`).
O site mostra as duas, com seletor "v1 ao vivo / v2 revisada" e uma tela "O que mudou".

Os tipos estão em `packages/shared/src/index.ts`: `TurnQuality`, `Proposal`, `Turn`,
`ClaimReview`, `V2Response`, `EVASION_TYPES` e `Debate.v2_published`.

Primeiro alvo: debate `band-2turno-2026`. Depois, o mesmo módulo de turnos roda ao vivo na sexta
(fora do escopo desta entrega).

## 1. Worker (`apps/worker`)

### 1.1 Agrupamento em turnos — `src/v2/turns.ts` (função pura, com testes)

`buildTurns(segments, maps, candidates): DraftTurn[]`, com `DraftTurn = { person, segment_ids, start_ms, end_ms }`.

- Ordena por `start_ms`. Resolve o falante com `resolveSpeaker` (`@debate/shared`).
- Ignora `BREAK` (intervalo) e segmentos com falante `null`, sem quebrar o turno.
- Um turno é uma sequência de falas do **mesmo candidato**. Ele fecha quando:
  - fala o mediador ou o outro candidato com uma fala "de verdade", isto é, ≥ 12 palavras ou ≥ 6 s;
  - ou há um silêncio maior que 30 s entre as falas do candidato.
- Interjeições curtas (< 12 palavras e < 6 s) de outra pessoa no meio **não** fecham o turno e não entram nele.
- Só entram turnos de candidatos (ids de `candidates`).

### 1.2 Contexto e pergunta — `src/v2/context.ts` (função pura, com testes)

`turnContext(turn, allSegments, maps, candidates)` devolve:

- `mediatorLines`: as últimas falas do mediador antes de `turn.start_ms`, numa janela de 6 min, até 8 falas,
  **sem filtro de tamanho** (falas curtas como "Candidato Flávio, 2 minutos" entram, porque dizem quem responde).
  Cada linha leva o texto inteiro, limitado a 1200 caracteres.
- `opponentLine`: o turno ou a fala imediatamente anterior do outro candidato, se houver, como contexto e não
  como pergunta (limite de 1200 caracteres).
- `text`: o texto completo do turno (os `segments.text` concatenados com espaço). Se passar de 12 000
  caracteres, corta o meio e marca "[…]".

A **pergunta é identificada pelo modelo**, na mesma chamada da rubrica, a partir de `mediatorLines` e
`opponentLine`. Regras no prompt:

- A pergunta é a do mediador, mesmo quando o candidato é o segundo a responder ou está na réplica ou tréplica.
- Avisos de tempo, chamadas ("candidato X, o senhor tem 2 minutos") e procedimentos não são pergunta:
  servem só para saber quem responde.
- Sem pergunta do mediador (confronto direto entre candidatos), a pergunta é a provocação do adversário
  (`question_source: "adversario"`).
- Se não houver nenhuma das duas, `"nenhuma"`.

### 1.3 Rubrica do turno — `src/v2/prompts.ts`

Função `turnPrompt(who, ctx)` que devolve `ChatMessage[]`. Reaproveita `IMPARCIALIDADE` e `SO_JSON` de
`src/prompts.ts`: exporte-os de lá se ainda não forem exportados, sem mudar o texto.

A saída é um JSON com:

- `question: string | null`;
- todos os campos de `TurnQuality`;
- `proposals: Proposal[]`, sem `score`, que é calculado no código como a soma dos quatro booleanos.

Rubrica de evasão, literal no prompt:

| Nota | Significa |
|---|---|
| 0–2 | Responde à pergunta logo no começo, de forma direta |
| 3–5 | Responde, mas só depois de desviar ou de forma parcial |
| 6–8 | Fala de outro assunto e toca na pergunta só de passagem |
| 9–10 | Não toca na pergunta: contra-ataca, adia ("daqui a pouco a gente fala") ou faz campanha |

Regras do prompt:

- Divida a pergunta em partes (`question_parts`, por exemplo uma pergunta sobre segurança e maioridade penal
  tem 2 partes) e conte quantas partes foram de fato respondidas (`parts_answered`).
- Responder exige posição ou conteúdo sobre a parte. Mencionar o tema não basta.
- `answer_quote` é o trecho literal que responde, ou `""` quando o turno não respondeu.
- Sem pergunta (`question_source: "nenhuma"`): `question_parts: []`, `parts_answered: 0` e a evasão é avaliada
  contra o tema em debate. **Não existe** a regra antiga "sem pergunta → respondeu".
- `evasion_type` é `null` quando a evasão é ≤ 2; senão, um de `EVASION_TYPES`.
- `substance` vai de 0 a 10. Uma proposta vaga ("vou cuidar da saúde") não é substância.
- **Propostas**: promessas e propostas do próprio candidato ("vou fazer", "no meu governo", programa com
  nome). Para cada uma, marque `what`, `how_much`, `how` e `when` (o quê específico; quanto ou meta; como,
  ou de onde vem o dinheiro; prazo). Exemplos de presente e ausente: "prontuário único no SUS" × "vou cuidar
  da saúde"; "meio milhão de vagas" × "mais vagas"; "usando o espaço de R$ 200 bi" × "tem dinheiro";
  "até 2028" × sem prazo. Máximo de 6 propostas por turno, e nada de ataques disfarçados de proposta.

Schema zod em `src/v2/schemas.ts`:

- números limitados ao intervalo;
- `parts_answered` limitado a `question_parts.length`;
- `evasion_type` fora do enum vira `null`.

Modelo: `process.env.MODEL_RUBRIC || "anthropic/claude-sonnet-5.5"`, com `temperature: 0.1`, `jsonMode: true`,
timeout de 90 s e `chatJson` de `src/llm.ts`.

### 1.4 Revisão das checagens — `src/v2/review.ts`

Para cada claim com `status = 'done'` e `verdict` preenchido, gera uma `claim_reviews`:

1. **Regra sem fonte (no código, sem modelo):** `falso` ou `enganoso` com `sources` vazio vira `sem_dados`,
   com `reason` "veredito sem fonte que o sustente".
2. **Duplicatas** (`duplicate_of` aponta para outra claim): não chamam o modelo. Copiam a revisão da
   original, depois que a original for revisada.
3. **Revisão pelo modelo:** todas as outras. Prompt `reviewPrompt(who, claim, siblings)`, em que `siblings`
   são as outras afirmações da mesma fala (`segment_id`) e de falas vizinhas até 3 min antes, com veredito e
   explicação. O modelo:
   - divide a afirmação em fatos atômicos (`parts`, cada um com veredito e `central`: se carrega o ponto da afirmação
     ou é só contexto). Fato central falso com contexto verdadeiro dá `falso`; central verdadeiro com detalhe errado dá `impreciso`;
   - confere se a explicação e os números sustentam o veredito (coerência);
   - confere se não contradiz o veredito de uma afirmação irmã equivalente;
   - devolve o veredito final, a explicação, as fontes, a confiança e uma `reason` de 1 frase quando muda.

   **Agregação dos fatos, no código:** todos verdadeiros → `verdadeiro`; todos falsos → `falso`; mistura de
   verdadeiros com falsos ou imprecisos → `impreciso`. Se o modelo disser `enganoso` com fatos verdadeiros,
   mantém `enganoso`. Sem fatos (`parts` vazio), usa o veredito do modelo. Depois, aplica de novo a regra
   sem fonte. Antes de tudo isso, se algum fato central é `sem_dados` e nenhum central é `falso` ou `enganoso`,
   o veredito é `sem_dados` (contexto verdadeiro não confirma o que a afirmação diz).

   Modelo: `MODEL_FACTCHECK` com `webSearch` e os mesmos providers da checagem atual
   (`CHECK_PROVIDERS` e `CHECK_RETRY_PROVIDERS` de `analysis.ts`; exporte-os se preciso).
   Concorrência: 4.
4. `changed` = (veredito da revisão ≠ `claims.verdict`).
5. Claims com `edited_by_editor = true`: a revisão copia a v1 sem chamar o modelo, porque o editor vence.

Casos que a revisão precisa acertar no debate da Band:

| Claim | Esperado |
|---|---|
| #110 | Afirmação composta → `impreciso` (salvo se o fato central é falso: aí `falso`) |
| #134 | Explicação dá média de 1,8, o valor citado → não pode ficar `falso` |
| #88 × #89 | Mesma fala → vereditos coerentes |
| #158 | `falso` sem fonte → `sem_dados` |

### 1.5 Script — `scripts/analyze-v2.ts`

```bash
pnpm --filter worker exec tsx scripts/analyze-v2.ts --slug band-2turno-2026 [--turns] [--reviews] [--limit N] [--dry] [--publish|--unpublish]
```

- Sem `--turns` nem `--reviews`, faz os dois.
- **Idempotente.** Os turnos são gravados com upsert por `(debate_id, start_ms)`: se o agrupamento mudar,
  apaga os turnos do debate que não existem mais. Turno já `done` com os mesmos `segment_ids` não é
  reavaliado, a não ser com `--force`. Revisões existentes não são refeitas, a não ser com `--force`.
- `--dry`: agrupa e imprime os turnos (id, pessoa, duração, ids dos segmentos e início do texto), sem chamar
  o modelo nem gravar.
- `--publish` e `--unpublish` só mudam `debates.v2_published`.
- Ao final, imprime um resumo por candidato: turnos, evasão média, % de partes respondidas, propostas e nota
  média de concretude, quantas checagens mudaram de veredito e quais.
- Lê `DATABASE_URL` do `.env` como os outros scripts. Use `src/db.ts` se servir; senão, `pg` direto. O
  script não depende do worker estar rodando.

### 1.6 Carga local para teste — `scripts/load-dump.ts`

```bash
tsx scripts/load-dump.ts <dump.json>
```

Carrega um dump `{debate, segments, claims, speaker_map}` (formato de
`.../scratchpad/debate-dump.json`) num Postgres **local**, preservando os ids e ajustando as sequences.
Ele se recusa a rodar se `DATABASE_URL` não apontar para um banco que exista só na máquina:

- se a porta for 5433, recusa, porque é o túnel de produção;
- exige o host `localhost` ou `127.0.0.1` **e** o nome do banco terminado em `_local`.

### 1.7 Testes

`src/v2/*.test.ts` (rodados por `pnpm --filter worker test`; ajuste o glob do script `test` para incluir
`src/v2/*.test.ts`) cobrem:

- `buildTurns`: falas fatiadas viram 1 turno; interjeição curta não quebra o turno; fala longa do mediador
  quebra; intervalo é ignorado;
- `turnContext`: inclui a fala curta do mediador e não usa a fala do adversário como pergunta do mediador;
- a agregação de vereditos;
- a regra sem fonte;
- o schema zod (limites e `evasion_type` inválido).

## 2. Site (`apps/web`)

### 2.1 Dados

- Inclua `v2_published` em `DEBATE_COLS` e `PUBLIC_DEBATE_COLS` (`src/lib/feed.ts`) e no `toDebate`.
- Novo `GET /api/debates/[slug]/v2` → `V2Response`:
  - Se `v2_published = false`, responde 404, a não ser que `requireEditor(req)` passe (prévia do editor).
  - Cache: público publicado → `cachedJson` com cache curto (60 s); editor → sem cache.
  - Os turnos só levam `status = 'done'`.
- Hook `useV2(slug, enabled)` em `src/lib/useV2.ts`: busca uma vez quando `enabled` (a v2 não muda ao vivo
  nesta entrega).

### 2.2 Placar v2 — `src/lib/score-v2.ts` (com `score-v2.test.ts`)

`computeScoreboardV2(candidates, turns, claims, reviews, speakerMaps): CandidateScoreV2[]`.

Métricas e pesos:

| Métrica | Peso | Cálculo |
|---|---|---|
| Veracidade | 35 | Igual à v1 (`score.ts`), mas usando o veredito da revisão quando houver (verdict/confidence da `claim_reviews`) |
| Respostas diretas | 30 | Por turno com pergunta (`question_parts.length > 0`): `(parts_answered/parts_total) × (1 − evasion/10) × 100`. Turno sem pergunta não entra |
| Substância | 10 | `substance × 10`, por turno |
| Propostas | 10 | Média de `score/4 × 100` das propostas do candidato, com 2 propostas fictícias de nota 50; o peso efetivo é `10 · n/(n+2)` (como a veracidade); sem propostas, sai da nota |
| Clareza | 10 | `clarity × 10`, por turno |
| Respeito | 5 | Como na v1, por turno |

- Os turnos pesam pela duração em segundos, limitada a [5, 180].
- O encolhimento para 50 é de **20 s** (a v1 usa 60 s).
- A nota final é a média ponderada das métricas disponíveis, como na v1.
- `CandidateScoreV2` estende a forma de `CandidateScore` com `metrics.proposals` (`MetricValue`) e `turns`
  (número de turnos avaliados), para que `Scorebar` e `Metrics` reaproveitem o máximo possível.
- Exporte `METRICS_V2` (`MetricDef`), com os textos de ajuda em linguagem simples, e a constante
  `METHOD_CHANGES: { title: string; body: string }[]`, com 5 itens do que mudou no método:
  - nota por resposta inteira;
  - pergunta certa;
  - rubrica de evasão;
  - propostas;
  - checagens revisadas.

### 2.3 Interface

- **Seletor de versão:** em `DebateView`, quando a v2 existe (`debate.v2_published`, ou prévia do editor
  com `?v=2`), aparece um seletor "Ao vivo (v1) / Revisada (v2)" perto do placar.
  - Padrão: v1. A escolha vai para a URL como `?v=2`, para poder compartilhar.
  - Em v2, `Scorebar` e `Metrics` usam `computeScoreboardV2`.
  - Os cards de checagem mostram o veredito revisado, com o selo "revisado" quando `changed`, e, ao abrir o
    card, a `reason` e os fatos (`parts`).
- **"O que mudou"** (modal, no padrão do `HowModal`), com um botão ao lado do seletor:
  1. Nota geral v1 → v2 por candidato e a diferença de cada métrica.
  2. Os 5 turnos que mais mudaram em "respostas diretas", comparando a média da v1 nos segmentos do turno
     com a v2 do turno. Cada um mostra a pergunta, a evasão nova, o tipo, `answer_quote` (ou "não
     respondeu") e um link para o momento no vídeo, se já houver no projeto um jeito de pular para o tempo.
  3. Checagens que mudaram de veredito: v1 → v2 e a `reason`.
  4. Propostas por candidato com nota de concretude (as 5 mais concretas e as 5 mais vagas).
  5. `METHOD_CHANGES`.
- **HowModal:** em v2, mostra o texto do método v2, com a rubrica de evasão e as propostas. Em v1, mantém o
  texto atual.
- Siga o estilo existente (`src/styles/public/*`, tokens e componentes de `ui.tsx`). Funciona no celular.

### 2.4 Testes

- `score-v2.test.ts`: evasão alta derruba respostas diretas; turno sem pergunta não entra; as propostas pesam
  `10·n/(n+2)`; a revisão substitui o veredito.
- `pnpm --filter web typecheck`, `pnpm --filter web test` e `pnpm --filter web build` passam.

## 3. Ordem de execução

1. Schema e tipos (feito).
2. Worker e site em paralelo, em arquivos separados.
3. Revisão dos dois diffs contra esta especificação.
4. Carga do dump num Postgres local e `analyze-v2` sobre ele, para ver o resultado e ajustar os prompts.
5. Com OK do Felipe: rodar `analyze-v2` em produção pelo túnel (o debate já acabou, então é uma sessão só);
   deploy do site (push na main); `--publish`.

## 4. v2 ao vivo e formatos de debate

Objetivo: no debate de sexta (23/10), a v2 é calculada durante a transmissão, e o worker passa a lidar com formatos variados
(jornalistas, eleitores, mais de dois candidatos, direito de resposta, considerações finais). A v1 continua igual.
Schema e tipos já estão prontos em `db/schema.sql` e `packages/shared/src/index.ts`:
`debates.v2_live`, `debates.format_hint`, tabela `question_marks`, `JOURNALIST`, `VOTER`, `ASKER_ROLES`, `TURN_BLOCKS`,
`TurnQuality.question_from`, `question_by_editor` e `block`, `TurnStatus` com `"obsolete"`, `QuestionMark`,
`ClaimReview.rev` e `FeedResponse.turns` e `claim_reviews`.

### 4.1 Papéis de quem pergunta: `jornalista` e `eleitor`
- São como o mediador: nunca avaliados. `isSkippedSpeaker` (worker) inclui os dois; v1 e v2 os ignoram como candidatos.
- A atribuição de falante por IA (`analysis.ts`, prompt e validação de `choice`) aceita os dois; `personName` mostra "Jornalista" e "Eleitor".
- `context.ts`: `mediatorLines` vira `askerLines`, com `{ start_ms, role: AskerRole, text }`, e inclui os três papéis de `ASKER_ROLES`.
  O prompt mostra cada linha com o papel ("Mediador:", "Jornalista:", "Eleitor:").
- O site e o editor exibem os nomes; o editor atribui pelos menus e pelos atalhos (escolher teclas livres, por exemplo `j` e `e`, se não conflitarem).

### 4.2 Mais de dois candidatos, `question_from`, blocos
- O contexto troca `opponentLine` por `opponentLines`: o último turno de cada OUTRO candidato que terminou antes do turno, na janela
  `MEDIATOR_WINDOW_MS`, em ordem cronológica, no máximo 3, cada um com o nome do candidato.
- O prompt lista os candidatos do debate e pede:
  - `question_source`: `mediador`, `jornalista`, `eleitor`, `adversario` ou `nenhuma`;
  - `question_from`: o NOME do candidato que perguntou (quando é `adversario`), mapeado para o id no código com o mesmo casamento por
    nome usado no worker; o papel nos outros casos; `null` em `nenhuma`. Se o nome não casar, cai para `null`;
  - `block`: um de `TURN_BLOCKS`.
- Regras novas na seção 1 do prompt:
  - considerações finais: `block` `consideracoes_finais`, `question_source` `nenhuma` (fica fora de respostas diretas), evasão contra o tema;
  - direito de resposta: `block` `direito_de_resposta`; a pergunta é a acusação que gerou o direito, `question_source` `adversario`,
    `question_from` quem acusou; evasão mede se respondeu à acusação;
  - pergunta de jornalista ou eleitor vale como a do mediador (`question_source` é o papel).
- `rubric.ts` valida e normaliza os campos novos (schema em `schemas.ts`), com testes.

### 4.3 "Pergunta atual" marcada pelo editor e formato do debate
- `question_marks`: o editor marca a pergunta em vigor; `at_ms` é o tempo da mídia no momento da marca (o maior `end_ms` dos segmentos
  do debate, calculado no servidor, ou um `at_ms` enviado pelo editor). `question` null volta ao automático.
- Para um turno, vale a última marca com `at_ms <= turn.end_ms` (o editor costuma digitar enquanto o candidato já responde).
  Se ela tem texto, o prompt recebe "PERGUNTA EM VIGOR (informada pelo editor): …" com a instrução de usá-la como a pergunta, com
  `question_source` igual ao papel de quem perguntou (o modelo infere; na dúvida, `mediador`), salvo quando o turno é de confronto
  direto, direito de resposta ou considerações finais, que seguem as regras de 4.2. O código grava `question_by_editor = true` quando
  a marca foi passada e o modelo devolveu uma pergunta.
- `format_hint`: quando existe, entra no começo do prompt como "Formato do debate (informado pelo editor): …", limitado a 2000 caracteres.
- Mudar a marca ou o formato NÃO reavalia turnos já fechados (a nota ao vivo não fica pulando). O script `analyze-v2.ts --force` reavalia tudo.

### 4.4 Worker ao vivo — `src/v2/live.ts` (classe `LiveV2`)
- Extrair do `scripts/analyze-v2.ts` a lógica reutilizável (carregar dados, avaliar e gravar turno, planejar e gravar revisões) para
  `src/v2/run.ts`. O script e o `LiveV2` usam o mesmo código. O comportamento do script não muda, salvo:
  - nunca `DELETE` em `turns`: um turno que deixou de existir vira `status = 'obsolete'` (o feed é por rev e não sabe apagar).
    Um turno novo com o mesmo `start_ms` reaproveita a linha (upsert por `(debate_id, start_ms)`);
  - a revisão desatualizada é sobrescrita por upsert, nunca apagada.
- O `Pipeline` cria o `LiveV2`, que roda um laço a cada 10 s (sem sobreposição, como o `sweep`) enquanto `debates.v2_live` estiver
  ligado (lido a cada volta). Para no `close` e entra no `drain` do encerramento.
- Fechamento de turno, a cada volta:
  - carrega todos os segmentos do debate (cerca de 1000 linhas, aceitável a cada 10 s) e roda `buildTurns`;
  - um turno está FECHADO quando existe, depois do seu fim, uma fala real (`isRealSpeech`) de outra pessoa resolvida (inclusive de
    quem pergunta), ou quando a mídia (maior `end_ms`) passou de `turn.end_ms + TURN_GAP_MS`;
  - não fecha enquanto algum segmento do turno, ou o segmento que o fechou, estiver esperando atribuição de falante (sem `speaker_ai`,
    sem override e sem mapa do editor, com 6 palavras ou mais);
  - turno fechado sem linha, ou com linha desatualizada (mudou `segment_ids`, `person` ou `end_ms`), entra na fila de avaliação;
  - turno salvo que não corresponde a nenhum turno atual (o `start_ms` sumiu) e que está antes do último turno fechado vira `obsolete`.
- Revisões: a cada volta, as checagens `done` sem revisão, ou com revisão desatualizada (`planReviews` e `isStaleReview`), entram na
  fila. Duplicata espera a revisão da raiz.
- Filas com `pLimit`: rubrica 4, revisão 2. Em voo por chave (`start_ms` e `claim_id`). Falha registra no log e tenta de novo na
  volta seguinte até 3 tentativas por chave (em memória); depois grava `status = 'error'` no turno.
- Prazo esperado: nota do turno em 1 a 2 minutos depois do fim; revisão em até 3 minutos depois da checagem.
- Testes de funções puras: decisão de fechamento, escolha da marca de pergunta, turnos órfãos.

### 4.5 Site: feed incremental e editor
- O feed (`getFeedFresh`, `live.js`, `snapshot.js`) passa a levar `turns` e `claim_reviews` com `rev > since`, pelo mesmo mecanismo
  das outras tabelas, inclusive no cálculo de `window_from`. Público: só com `v2_published`. Editor: sempre.
- `useFeed` mescla turnos por `id` e revisões por `claim_id`. Turno `obsolete` sai da lista. `useV2` passa a ler do feed; quando
  `v2_published` vira true no meio da sessão, busca uma vez a linha de base (rota `/v2` ou snapshot) e segue pelo feed.
- O placar v2 ignora turnos que não estão `done`. Respostas diretas contam `question_source` diferente de `nenhuma`
  (`jornalista` e `eleitor` contam como `mediador`). Nada pode supor exatamente dois candidatos.
- Editor:
  - caixa "Pergunta atual", com texto, "Marcar" e "Voltar ao automático", que mostra a marca vigente e há quanto tempo;
    `GET`/`POST /api/debates/[slug]/question` (com `requireEditor`, texto até 1000 caracteres);
  - no formulário do debate: `format_hint` (textarea), "v2 ao vivo" (`v2_live`) e "Publicar v2" (`v2_published`), pelo `PATCH`
    existente;
  - papéis `jornalista` e `eleitor` nos menus de falante e nos atalhos.

### 4.6 Decisões de implementação e operação
- **Fechamento:**
  - Fala com `speaker_ai_reason` preenchido já foi tentada e não segura o fechamento.
  - A espera por atribuição cobre até 60 s antes do turno e tem teto de 120 s.
  - Interrupção sobreposta fecha o turno, como no `buildTurns`.
- **Falhas:**
  - Ao vivo, a rubrica corta em 45 s, com 2 retentativas e concorrência 4. A revisão corta em 120 s, com 1 retentativa.
    Na simulação, algumas chamadas levaram mais de 70 s por latência do provedor, e esperar segurava a fila.
  - Turno que falha 3 vezes vira `error` e volta a ser tentado a cada 3 min, em até 3 ciclos. Uma nota `done` anterior nunca é
    apagada por erro.
- **Encerramento:**
  - O laço v2 continua durante o `drain` do Analyzer. O `finalize` tem prazo total de 180 s e o `markEnded` não espera por ele.
  - `final` (fechar o turno aberto e marcar órfãos) só quando o debate terminou de fato; deploy e SIGTERM não fecham nada.
- **`question_by_editor`:** só quando a pergunta veio de quem pergunta (mediador, jornalista ou eleitor), fora de confronto, direito de
  resposta e considerações finais.
- **Atribuição de falante:** "jornalista" e "eleitor" só quando a pessoa é apresentada ou se apresenta assim.
- **Site:**
  - No público, a revisão de checagem oculta ou editada pela redação vai sem conteúdo.
  - Quando a v2 é publicada no meio da sessão, o público refaz o snapshot. O `/v2` tem cache de 7 s.
  - As caixas "v2 ao vivo" e "Publicar v2" salvam na hora; publicar e despublicar pedem confirmação.
- **Simulação:** `scripts/replay-live-v2.ts` reproduz um trecho de um debate gravado numa cópia no banco local, com o `LiveV2` real.
  Recusa a produção. Exemplo:
  `env DATABASE_URL=postgres://felipesousa@127.0.0.1:5432/debate_local pnpm --filter worker exec tsx scripts/replay-live-v2.ts --start-min 15 --minutes 4 --speed 2`.
  Resultado na Band, de 15:00 a 19:00 a 2x: 11 de 11 turnos avaliados, nota em mediana 24 s (máxima 44 s) depois do fim do turno,
  e 8 revisões com mediana de 28 s.
- **Ordem para ligar em produção:**
  1. Aplicar o schema (`pnpm db:migrate`) antes do deploy do site.
  2. Fazer o deploy do worker e do site.
  3. No editor, preencher o formato e ligar "v2 ao vivo".
  4. Publicar a v2 só depois de conferir.
