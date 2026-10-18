# Checagem ao vivo de debates — plano

Site público que mostra o player do YouTube do debate e, ao lado, transcrição,
checagem de fatos e placar de qualidade das respostas, atualizados para todos.
O processamento roda uma vez só (worker); visitantes só leem o feed.

## Estrutura (pnpm workspace, TypeScript, Node 22+)

```
db/schema.sql              schema Postgres (fonte da verdade, já escrito)
packages/shared/src/       tipos e helpers compartilhados (já escrito) — pacote "@debate/shared"
apps/worker/               processo único: captura → transcrição → IA → Postgres
apps/web/                  Next.js (App Router): página pública, painel do editor, API
.env.example               variáveis
```

Variáveis de ambiente (as duas apps leem do ambiente; localmente, `.env` na raiz):
- `DATABASE_URL`
- `ASSEMBLYAI_API_KEY` (worker)
- `OPENROUTER_API_KEY` (worker)
- `MODEL_FAST` (padrão sugerido: um modelo barato/rápido no OpenRouter, ex. `openai/gpt-5-mini` ou `qwen/...` — confirme um ID válido em https://openrouter.ai/models)
- `MODEL_FACTCHECK` (modelo forte; a busca web vem do plugin web do OpenRouter)
- `EDITOR_TOKEN` (web) — senha do painel do editor

## Worker (`apps/worker`)

Loop principal: a cada 3 s lê os debates com `status = 'live'` (suporta um por vez é suficiente;
use o primeiro). Ao ver `live`, inicia o pipeline; ao ver `stopping`, encerra limpo e marca `ended`.
Grava `worker_heartbeat = now()` a cada ciclo. Rodar também via CLI para teste:
`pnpm --filter worker start` (modo loop) e `pnpm --filter worker run once -- --slug teste` (força um debate).

### 1. Captura de áudio
- `source_url` é URL do YouTube (live ou vídeo gravado) ou caminho de arquivo local.
- YouTube: `yt-dlp -f bestaudio -g <url>` para obter a URL do stream; então
  `ffmpeg [-re] -ss <source_start_s> -i <url> -ac 1 -ar 16000 -f s16le -` → PCM no stdout.
  Para vídeo gravado (não live) use `-re` para simular tempo real. Para live, sem `-re` e sem `-ss`.
  Detecte live via `yt-dlp -J` (`is_live`).
- Arquivo local: mesmo ffmpeg com `-re`.
- Ao iniciar um vídeo gravado, se `offset_s = 0`, grave `offset_s = source_start_s`
  (posição no vídeo = audio_ms/1000 + offset_s).
- Se o ffmpeg cair numa live, tenta reconectar com backoff; o relógio de áudio continua
  somando a partir de onde parou (registre isso no log; o editor recalibra o offset se precisar).

### 2. Transcrição ao vivo — AssemblyAI Universal Streaming (v3, WebSocket)
- Consulte a documentação atual (https://www.assemblyai.com/docs — streaming v3) para:
  URL do WebSocket, autenticação, parâmetro de modelo com suporte a português
  (o "Universal-3 Pro Streaming" / multilíngue), `speaker_labels` (diarização em streaming),
  formato dos eventos (`Begin`, `Turn` com `end_of_turn`, palavras com `start`/`end` em ms,
  `speaker`), e `Terminate`. Não invente parâmetros: leia a doc e use exatamente.
- Envie PCM em pedaços de ~50–100 ms.
- Parciais (turno ainda aberto) → atualize `debates.live_text`, `live_speaker`, `live_audio_ms`
  no máximo 1x por segundo (throttle).
- Turnos fechados (end_of_turn) entram no montador de segmentos.

### 3. Montador de segmentos (o "corte com sentido")
- Junta turnos consecutivos do mesmo rótulo de falante num segmento aberto.
- Fecha o segmento quando: o falante muda; OU silêncio > 4 s; OU o segmento passa de 45 s —
  nesse caso fecha no fim da última frase completa (., ?, !) e o resto inicia o próximo segmento.
- Monta `sentences` (frases com start_ms/end_ms a partir dos tempos das palavras).
- Ao fechar: INSERT em `segments` e enfileira a análise.
- Segmentos com menos de ~12 palavras: grava com `analysis_status = 'skipped'` (não analisa).

### 4. Atribuição de falante por IA (barato)
- O diarizador dá rótulos ("A", "B"...). A cada segmento fechado de um rótulo ainda sem entrada
  em `speaker_map`, peça ao `MODEL_FAST` (com os últimos ~6 segmentos de contexto e a lista de
  candidatos) qual pessoa é aquele rótulo: id do candidato, "mediador", "outro" ou "incerto".
  Se não for "incerto", INSERT em `speaker_map` com `source = 'ai'`. Nunca sobrescreva
  `source = 'editor'`. Pistas: o mediador anuncia nomes ("candidato Lula, o senhor tem...").

### 5. Análise de cada segmento (fila com concorrência 3, p-limit)
Só para segmentos cujo falante resolvido (`resolveSpeaker`) seja um candidato **ou ainda nulo**
(nulo: analisa mesmo assim; o placar é calculado na leitura, então corrigir o falante depois
corrige o placar). Mediador/outro → `skipped`.

a) **Qualidade** (`MODEL_FAST`, saída JSON validada com zod): recebe a última pergunta/fala do
   mediador ou adversário anterior + o segmento. Produz `Quality` (ver shared). Critérios no prompt:
   respondeu ao que foi perguntado, clareza, evasão, ataque pessoal; nota 0–10 justificada em 1–2
   frases neutras. Prompt em português, instrução explícita de imparcialidade.

b) **Extração de afirmações** (`MODEL_FAST`, JSON): recebe as frases numeradas
   (`[3] texto...`) e a lista das afirmações já registradas neste debate (id + claim, últimas 80).
   Retorna só afirmações **verificáveis com dados públicos**: números, estatísticas, fatos
   históricos, atos de governo, votações, citações atribuídas. Exclui opinião, promessa,
   previsão, ataque genérico, frase incompleta/ambígua. Cada item: `sentence_index`, `quote`
   (literal), `claim` (autocontida: quem, o quê, quando — sem pronomes soltos),
   `duplicate_of` (id de afirmação equivalente já registrada, ou null). Máx. 4 por segmento.
   `start_ms` = início da frase indicada.

c) **Checagem** (`MODEL_FACTCHECK` com o plugin web do OpenRouter — confira na doc
   https://openrouter.ai/docs como habilitar busca web e como vêm as citações/annotations):
   para cada afirmação não duplicada: status `checking` → resultado JSON:
   `verdict` (Verdict), `explanation` (2–4 frases, neutras, com números), `sources`
   (use as URLs reais retornadas pela busca; nunca invente), `confidence` 0–1.
   Regra: sem fonte confiável → `sem_dados`. Duplicada → copia o veredito da original
   (status `done`, `duplicate_of` preenchido) sem nova chamada.
   Data de hoje no prompt (o modelo deve considerar dados mais recentes).

- Erros de API: 2 retries com backoff; depois `status/analysis_status = 'error'`. Nunca derrubar o worker.
- Logs claros no stdout (Guará mostra logs).

## Site (`apps/web`, Next.js App Router, sem Tailwind obrigatório — CSS próprio ok)

### API (route handlers, `pg` com pool)
- `GET /api/debates/:slug/feed?since=N` → `FeedResponse` (shared). Rows com `rev > since`.
  Header `Cache-Control: public, s-maxage=2, stale-while-revalidate=5` (CDN/proxy segura picos).
  O `debate` só vem se `debate.rev > since`. `rev` da resposta = maior rev visto.
- Editor (todas exigem header `x-editor-token: EDITOR_TOKEN`, sem cache):
  - `POST /api/debates` cria debate {slug, title, youtube_id, source_url, source_start_s, candidates}
  - `PATCH /api/debates/:slug` atualiza {title, youtube_id, source_url, source_start_s, offset_s, candidates, status}
  - `PUT /api/debates/:slug/speakers` {label, person} → upsert em speaker_map com source 'editor'
  - `PATCH /api/debates/:slug/segments/:id` {speaker_override}
  - `PATCH /api/debates/:slug/claims/:id` {status: 'hidden'|'done', verdict?, explanation?} → marca edited_by_editor
  - `GET /api/debates` lista (para o editor)

### Página pública `/d/[slug]`
- Topo: título, selo "AO VIVO" quando status=live, e aviso fixo e visível:
  "Transcrição, notas e checagens geradas automaticamente por inteligência artificial.
  Podem conter erros. Confira as fontes."
- Layout: player do YouTube (IFrame Player API, `youtube_id`) à esquerda/topo; painel à direita.
  No celular, player no topo grudado e painel embaixo.
- **Placar** (acima do painel): um cartão por candidato (cor do candidato): nota média de qualidade
  (média dos `quality.score` dos segmentos atribuídos a ele), nº de falas avaliadas e contagem de
  checagens por veredito (barrinha empilhada). Calculado no cliente com `resolveSpeaker`.
  Duplicadas não contam duas vezes. Ocultas não contam.
- Abas: **Checagens** (padrão) | **Transcrição** | **Notas**.
  - Checagens: cards em ordem mais recente primeiro: falante (nome+cor), botão de tempo "▶ 12:34"
    (seekTo `videoSeconds(start_ms)` e play), citação literal, afirmação, selo do veredito
    (cores: verdadeiro verde, falso vermelho, impreciso âmbar, enganoso laranja, sem dados cinza),
    explicação, fontes (links target=_blank rel=noopener), "verificando…" enquanto pending/checking.
    Filtro por candidato.
  - Transcrição: segmentos com nome do falante, tempo clicável; no fim a parcial `live_text` em
    itálico com "…". Auto-scroll quando o usuário está no fim.
  - Notas: por fala avaliada: nota, respondeu?/evasão/clareza, resumo, tempo clicável.
- Polling a cada 3 s com `since`; merge por id no estado; para quando a aba fica oculta
  (visibilitychange) e retoma ao voltar.
- Tempos exibidos como mm:ss / h:mm:ss da posição no vídeo.
- Visual: limpo, sério, legível, tema claro e escuro (prefers-color-scheme), português.

### Painel do editor `/editor` e `/editor/[slug]`
- Pede o token uma vez (guarda em localStorage), manda no header.
- `/editor`: lista debates + formulário de criação (candidatos: até 3, nome/id/cor).
- `/editor/[slug]`:
  - Campos: youtube_id, source_url, source_start_s, offset_s (com botões −5 −1 +1 +5 s), status
    com botões Iniciar (live) / Parar (stopping); mostra heartbeat do worker (verde se < 15 s).
  - Player do YouTube pequeno para calibrar + botão "Calibrar aqui": usuário pausa o vídeo no
    momento em que ouve a frase X; clica na frase X na lista → offset_s = player.getCurrentTime()
    − sentence.start_ms/1000.
  - **Atalhos de teclado**: mostra "Falando agora: rótulo B → (pessoa)". Teclas 1/2/3 = candidatos
    na ordem, M = mediador: mapeiam o `live_speaker` atual para a pessoa (PUT speakers). Mostra a
    tabela de rótulos → pessoa, editável.
  - Lista de segmentos recentes com seletor de falante (override).
  - Lista de checagens com botões Ocultar/Mostrar e edição de veredito/explicação.

## Deploy (Guará Cloud) — depois do teste local
- Postgres do catálogo; dois serviços (web com autoscaling, worker 1 instância), cada um com
  Dockerfile. Worker precisa de ffmpeg e yt-dlp na imagem.
- Script `pnpm db:migrate` aplica `db/schema.sql` (idempotente) — rodar no start de ambos.

## Fora do escopo agora
Login de usuários, múltiplos debates simultâneos no worker, GPU/modelos open source próprios.
