# Redes — checagem do que os candidatos publicam, com redação

Especificação técnica. O debate ao vivo (docs/analise-v2.md) continua como está. Este produto mora ao lado, com tabelas próprias,
e não muda o comportamento do worker de debate nem das páginas `/d/[slug]`.

## 0. O produto

O padrão é o de uma redação de checagem profissional (IFCN, NYT, Full Fact, Lupa, Aos Fatos), com IA em cada etapa e decisão final
humana:

1. **Captura.** Os posts oficiais dos candidatos são coletados sozinhos onde a plataforma permite. Nas outras, a redação cola o link.
   Cada post é guardado como prova: texto, transcrição do vídeo, cópia arquivada e hash para detectar edição ou apagamento.
2. **Extração e triagem.** A IA extrai as afirmações verificáveis e dá a cada uma uma nota de checabilidade e de dano potencial.
   A prioridade combina essas notas com o alcance do post.
3. **Memória de checagens.** Cada afirmação é comparada às checagens existentes. Se o candidato repete algo já checado, o post novo vira
   mais uma **ocorrência** da mesma checagem, e o veredito publicado já vale para ele. É o ganho de tempo real do sistema.
4. **Checagem assistida.** A IA faz a primeira checagem (busca web, fontes) e a revisão por fatos atômicos. Isso vira um rascunho,
   nunca a publicação.
5. **Redação.** Um editor assume a checagem, edita veredito, título, explicação e fontes e envia para revisão. **Outro** editor
   aprova e publica, ou devolve com nota (regra das duas pessoas). Tudo fica na trilha de auditoria.
6. **Publicação.** Há uma página pública por checagem, com marcação `ClaimReview` do schema.org (o padrão que Google e plataformas
   leem), todas as ocorrências com link para o original e para a cópia arquivada, e as correções públicas. Há também uma página por
   candidato e uma de metodologia.
7. **Correções.** Depois de publicada, toda mudança de veredito ou de texto gera um evento público de correção, mostrado na página.

Escala de veredito: a mesma do site (`verdadeiro`, `falso`, `impreciso`, `enganoso`, `sem_dados`), com os mesmos rótulos.

Schema em `db/schema.sql` (tabelas `people`, `social_accounts`, `social_posts`, `fact_checks`, `claim_occurrences`,
`fact_check_events` e `editors`). Tipos em `packages/shared/src/index.ts` (`Person`, `SocialAccount`, `SocialPost`, `FactCheck`,
`ClaimOccurrence`, `FactCheckEvent`, `PublicFactCheck` e constantes).

## 1. Worker de redes (`apps/worker/src/social/`)

É um processo próprio, `pnpm --filter worker social`, com entrada `src/social/index.ts`. Fica separado do worker de debate:
se cair, o debate não sente. Usa o mesmo `db.ts` e o mesmo `llm.ts`, com pool do banco de no máximo 2 conexões.

### 1.1 Coletores (`collectors/*.ts`)
Interface:
`interface Collector { platform; poll(account): Promise<{ posts: RawPost[]; followers?: number; externalId?: string }> }`.
`RawPost` traz `external_id`, `url`, `posted_at`, `text`, `media[]` e `metrics`.

| Plataforma | Como | Chave |
|---|---|---|
| Bluesky | `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=<handle>&limit=30` (posts próprios; reposts ignorados) e `app.bsky.actor.getProfile` para seguidores | nenhuma |
| YouTube | RSS `https://www.youtube.com/feeds/videos.xml?channel_id=<external_id>` (resolver o `channel_id` a partir de `@handle` uma vez, pela página do canal, e gravar em `external_id`) | nenhuma |
| Telegram | HTML público `https://t.me/s/<canal>` (mensagens com `data-post`, texto, data, visualizações) | nenhuma |
| X, Instagram, Facebook, TikTok, Threads | `mode = 'manual'`: entram por link enviado pela redação (1.2). Com `APIFY_TOKEN` e `APIFY_ACTOR_<PLATAFORMA>` definidos, um coletor Apify genérico roda o actor e mapeia os campos comuns. Sem as variáveis, nada roda. | opcional |

- **Ciclo:**
  - O laço lê as contas `active` com `mode = 'auto'` e faz o `poll` de cada uma no máximo a cada `SOCIAL_POLL_MS` (padrão 120 s),
    com concorrência 3.
  - O resultado é gravado em `last_polled_at` e `last_error`.
  - Posts novos entram por upsert em `(platform, external_id)`.
- **Repetição de um post já visto:**
  - Atualiza `metrics`.
  - Se o hash de `text` mudou, marca `edited_at` e volta o `status` a `new` para reextrair.
  - Post que some do feed não conta como apagado; apagamento só pela verificação de 1.4.
- Primeira coleta de uma conta: só os posts das últimas 72 h (`SOCIAL_BACKFILL_HOURS`).
- Falha de rede: registra e segue. Uma conta com erro não para as outras.

### 1.2 Envio por link (posts de redes sem coletor)
- A redação envia `{ url, person_id, text?, posted_at? }`. O site grava em `social_posts` com `source = 'editor'`,
  `status = 'new'`, plataforma deduzida do domínio e `external_id` = URL normalizada (sem query de rastreio).
- O worker tenta completar com `yt-dlp --dump-json --skip-download <url>`: descrição ou texto, data, métricas e se há vídeo.
  Se falhar e o editor mandou o texto, segue com ele. Se falhar e não há texto, vai para `error`, com a mensagem para a redação.

### 1.3 Processamento de um post (`process.ts`)
Fila por `status`, varrida a cada 10 s:
- **Mídia** (`fetching` e `transcribing`, um passo só: baixa e transcreve na mesma chamada, numa pasta temporária apagada no fim;
  `transcribing` só mostra à redação que o áudio já foi baixado, e depois de um reinício o passo recomeça do download): se houver
  vídeo ou áudio, lê os metadados (`yt-dlp --dump-json`, reaproveitando os que a preparação já leu), decide e baixa só o áudio
  (`-x`, formato `bestaudio[abr<=96]/bestaudio/worst`) para transcrever pela API REST assíncrona da AssemblyAI (upload,
  `POST /v2/transcript` com `language_code: "pt"` e espera). Grava `transcript`. Sem `ASSEMBLYAI_API_KEY`, pula a transcrição e usa só o texto.
  - **Duração:** o limite é `SOCIAL_MAX_VIDEO_MIN` (minutos, padrão 180), com a duração dos metadados também no YouTube. Acima do limite
    ou sem duração conhecida, o post segue só com título e descrição. Se os metadados do YouTube falham, o passo falha e conta tentativa.
  - **Tamanho:** `--max-filesize` proporcional, ~1 MB por minuto (mínimo de 10 MB, teto absoluto de 400 MB; 180 min = 180 MB). Arquivo
    maior que isso é pulado (o post segue só com o texto). O timeout do download é 10 min ou 5 min + 15% da duração.
  - **Ao vivo:** `live_status` `is_live`, `is_upcoming` ou `post_live` não baixa. O post fica em `fetching` **sem contar tentativa**, sai
    da fila por 10 min e a consulta se repete numa volta seguinte (a espera fica em memória; depois de um reinício a primeira consulta
    é na hora). Passadas 12 h esperando, segue só com o texto.
  - **Transcrição:** o caminho assíncrono aguenta 3 h (upload em stream, prazo de upload de 5 min ou o tempo de enviar a 200 KB/s). O
    prazo de espera é `0,5 × duração + 10 min` (3 h = 100 min; sem duração, 15 min), com consultas a cada 3 s (10 s acima de 30 min) e
    tolerância a 3 falhas de consulta seguidas. A duração vem dos metadados do download.
  YouTube: o yt-dlp usa `YTDLP_COOKIES_FILE`/`YTDLP_COOKIES_FROM_BROWSER`/`YTDLP_EXTRA_ARGS` (`ytDlpBaseArgs`) e, em erro "not a bot"/"Sign in", tenta de novo com os clientes `web_embedded`, `tv_embedded` e `mweb`, nos metadados e no áudio.
  Com `web_embedded`/`mweb` o YouTube pode não listar áudio separado; sobra o formato muxed de vídeo, que estoura o teto de tamanho.
  - **Legendas automáticas do YouTube (fallback):** se o áudio não está disponível, estoura o teto ou falha por bot/login depois dos
    clientes alternativos (ou se os metadados falham), o worker tenta as legendas antes de degradar para só texto:
    `yt-dlp --skip-download --write-auto-subs --sub-langs pt-orig,pt --sub-format vtt -o <pasta do post>/captions.%(ext)s -- <url>`,
    com `assertPublicUrl`, `withClientFallback`, sinal de cancelamento e pasta temporária por post. Só `pt-orig` e `pt` (`pt.*` puxa
    `pt-PT`, uma tradução, e dá HTTP 429); `pt-orig` tem preferência. O VTT vira texto corrido (sem tempos, tags, cabeçalho nem as
    linhas que a legenda automática repete) e é gravado em `social_posts.transcript`; a origem (`youtube_auto_captions`) vai só para o
    log, porque `PostMedia` não tem campo para ela. Vídeo ao vivo, acima do limite de duração ou sem duração conhecida não usa
    legendas, e legenda com mais de `SOCIAL_MAX_VIDEO_MIN × 200` palavras é descartada.
  - `SOCIAL_PREFER_CAPTIONS=1`: legendas primeiro, sem baixar o áudio (mais barato que a AssemblyAI); sem legenda, cai no áudio. O
    padrão é o áudio primeiro. As legendas são usadas só nos posts que já entram em `fetching` (hoje, os que têm `ASSEMBLYAI_API_KEY`).
- **Arquivo:** pede uma cópia em `https://web.archive.org/save/<url>` sem bloquear o post e grava `archive_url` só depois de uma
  resposta OK, com o `Content-Location` ou a URL final. Se o web.archive.org não confirma, tenta em seguida
  o archive.today (`https://archive.ph/submit/`) na mesma tentativa; só grava se a resposta trouxer uma URL de snapshot (páginas
  `/wip/`, `/submit/` e institucionais não valem). Se os dois falham, `archive_url` fica nulo e há mais uma tentativa depois.
  **Rearquivamento:** a cada 15 min (e uma volta no `--once`, dentro dos 20 s de espera do arquivamento), posts com `archive_url`
  nulo, não apagados, fora de `ignored` e coletados nos últimos 14 dias são tentados de novo, um por vez, com 60 s por tentativa e
  prioridade para os de checagem `published`. O backoff fica em memória (15 min, 1 h, depois 6 h) e há no máximo 5 tentativas por
  processo. O fallback para o archive.today é automático quando o
  web.archive.org falha, no arquivamento e no rearquivamento; `SOCIAL_ARCHIVE_TODAY=0` desliga.
  **Fila por serviço:** os pedidos ao web.archive.org e ao archive.today passam por uma fila global em memória por serviço (um
  pedido por vez, intervalo mínimo de 20 s e 30 s; `SOCIAL_ARCHIVE_INTERVAL_MS` troca os dois). Um 429 ou 503 pausa o serviço
  inteiro (`Retry-After`, ou backoff de 1 a 30 min) e o post volta à fila sem gastar tentativa; a fila guarda 200 pedidos
  (descarta o mais antigo) e o que não couber ou sobrar no `--once` fica para o rearquivamento.
- **Extração** (`extracting`):
  - O prompt é próprio de post (`prompts.ts` da pasta), com as mesmas regras de imparcialidade e verificabilidade do
    `extractionPrompt` da v1.
  - Saída: até 6 afirmações por chamada, `{ quote, claim, topic, checkworthiness 0–10, harm }`, e no máximo 15 por post.
  - **Transcrição longa:** dividida em blocos de ~1.500 palavras com 100 de sobreposição (resto menor que 300 palavras entra no último
    bloco; o título e a descrição vão só com o primeiro). A extração roda por bloco, 2 por vez; se um bloco falha, o passo falha e
    repete. Depois: dedupe entre blocos (mesma citação, ou afirmação com Jaccard ≥ 0,6 pela normalização do `match.ts`, ficando a de
    maior prioridade) e corte em 15 pela prioridade `checkworthiness + bônus de dano` (alto 1,5; médio 0,5; baixo 0).
  - Se o post é editado durante a extração, o `content_hash` continua descartando o resultado (checado depois de todos os blocos).
  - Afirmação verificável é fato, número, data ou ato; opinião, promessa e ataque genérico ficam de fora.
  - `quote` é o trecho literal do texto ou do bloco da transcrição em que a afirmação foi achada.
- **Memória** (`match.ts`), para cada afirmação:
  - **Candidatas:** as 8 checagens com maior similaridade lexical, por Jaccard de tokens normalizados (minúsculas, sem acento,
    sem stopwords, números preservados), entre as checagens dos últimos 180 dias, **inclusive as descartadas**, e as afirmações de
    debate `done` (`claims`, sem tocar no pipeline de debate).
  - **Confirmação:** com pelo menos uma candidata acima de 0,2, um modelo rápido (`MODEL_FAST`) decide se alguma é **o mesmo fato**
    (mesmo número, período e sujeito). Paráfrase conta; fato parecido com número diferente não conta.
  - **Casou com uma checagem existente:** cria uma `claim_occurrence` com `match_score` e um evento `matched`. Só a triagem tem
    `checkworthiness` e `harm` atualizados (o maior valor, com `baixo < medio < alto`), e só se algo muda; em `checking`, `review` ou
    `published` nada da checagem é tocado. Se a checagem estava `discarded`, ela volta a `triage`, com `assignee`, `reviewer` e
    `discard_reason` nulos, e entram os eventos `reopened` e `matched`.
  - **Concorrência:** a decisão e a criação são feitas sob um mutex em memória, com o pool recarregado dentro dele; dois posts com o
    mesmo fato no mesmo ciclo não geram duas checagens.
  - **Casou só com uma afirmação de debate:** cria a checagem nova com `ai_*` copiados da afirmação do debate (e da revisão v2, se
    houver) e uma ocorrência para cada lado (o post e o `debate_claim_id`).
  - **Não casou:** cria a checagem nova em `triage` com ocorrência `match_score = 1`.
- **Prioridade:** `priority = 100 × (checkworthiness/10)^1 × harmFactor × reachFactor`, limitada a 0–100. É uma função pura e testada.
  - `harmFactor`: baixo 0,6, médio 0,85, alto 1.
  - `reachFactor = 0,5 + 0,5 × min(1, log10(1 + views ou seguidores) / 7)`.
  - Uma checagem com várias ocorrências usa o maior alcance.

### 1.4 Checagem por IA e revisão (`check.ts`)
- Checagem em `triage`, `checking`, `review` ou `published` com `ai_status = 'pending'` roda o mesmo checador da v1 (`factcheckPrompt` e `factSchema` de
  `analysis.ts`, modelo `MODEL_FACTCHECK`, busca web, `reconcileSources`, regra "sem fonte → sem_dados"). Em seguida roda a revisão
  v2 (`reviewWithModel` de `src/v2/review.ts`). O resultado vai para `ai_verdict`, `ai_explanation`, `ai_sources`,
  `ai_confidence` e `ai_parts`, com evento `ai_checked`.
- **Não altere o comportamento de `analysis.ts`.** Só são permitidos `export` em constantes ou funções que já existem.
- A IA só escreve campos `ai_*`: nunca muda `status`, `verdict` nem `headline`. Nada é gravado em `fact_checks` enquanto ela
  trabalha (o `ai_status` continua `pending` até o resultado).
- Concorrência 2. Prazo de 150 s por tentativa e 1 retentativa. Falha grava `ai_status = 'error'` e a mensagem em `ai_error`
  (o sucesso zera `ai_error`), e a redação pode pedir de novo.
- A redação pode pedir "rechecar com IA": volta `ai_status` a `pending`.
- **Apagamento:** a cada 30 min, os posts com checagem `published` são verificados. HTTP 404 ou 410 na URL original (no YouTube, o oEmbed
  com 404 ou 401), confirmado em duas leituras com pelo menos 10 min de intervalo, marca `deleted_at`, e a página pública mostra "apagado pelo autor" com a cópia arquivada.

### 1.5 Sementes e operação
- Script `scripts/social-seed.ts`: cria ou atualiza `people` e `social_accounts` a partir de `social-seed.json`, um arquivo de
  exemplo com os candidatos do 2º turno.
  - Handles **marcados como "a confirmar"**: a redação confirma as contas oficiais pelo backoffice.
  - Só roda contra banco local, com a mesma guarda de `load-dump.ts`, a menos que receba `--prod` explícito.
- Os testes cobrem as funções puras: parse de cada coletor com fixtures, normalização de URL e plataforma, Jaccard e candidatas,
  prioridade, transições de status do post e mapeamento da extração.
- A fila de posts (`createPostQueue` em `process.ts`) recebe um **PostStore** (`postStore.ts`) e a memória de checagens
  (`memory.ts`) como dependências:
  - `queue.test.ts` roda os passos com o adapter em memória (`postStore.memory.ts`) e uma memória falsa.
  - `postStore.test.ts` é o teste de contrato: o mesmo conjunto roda nos dois adapters.
  - O Postgres só roda com `TEST_DATABASE_URL`. `pnpm --filter worker test:db` usa `debate_test_local` em 127.0.0.1:5432 e
    recria o banco a cada execução (DROP/CREATE + `db/schema.sql`), por isso exige host local e `_test` no nome.
  - Sem a variável, `pnpm --filter worker test` pula essa parte e não precisa de banco.

## 2. Backoffice (`apps/web`, área do editor)

### 2.1 Identidade
- `lib/editors.ts`:
  - `requireEditorIdentity(req)` devolve `{ name, role }` ou uma resposta de erro.
  - Aceita o `EDITOR_TOKEN` do ambiente (`{ name: "admin", role: "chefe" }`) ou um token de `editors`, comparado pelo sha256.
  - O cabeçalho é o mesmo `x-editor-token`. O `requireEditor` existente continua igual.
- `/editor/equipe`, só para chefe: lista, cria e desativa editores. Ao criar, mostra o token uma vez e grava só o hash.

### 2.2 Telas (todas sob `/editor`, com o `EditorGate` existente)
- **`/editor/redacao`, a fila.**
  - Abas por status (Triagem, Em checagem, Em revisão, Publicadas, Descartadas), com contadores.
  - Cartões ordenados por prioridade, cada um com:
    - pessoa, plataforma, trecho do post e afirmação;
    - checabilidade, dano e alcance;
    - veredito sugerido pela IA, com confiança;
    - número de ocorrências e idade.
  - Filtros: pessoa, plataforma, tema, "só minhas".
  - Ações rápidas: "Assumir" (vai para `checking`, com `assignee` = eu), "Descartar" (pede motivo) e "Juntar com…" (busca outra
    checagem e move as ocorrências, com evento `merged`).
  - Atualiza sozinha a cada 5 s, pelo `rev`. Uma checagem nova com prioridade 70 ou mais toca um aviso discreto e aparece destacada.
- **`/editor/redacao/[id]`, a mesa de checagem.**
  - **Coluna da esquerda, as ocorrências:** texto do post com o trecho destacado, transcrição recolhível, links para o original e o
    arquivo, métricas e data. Afirmações de debate levam ao `/d/[slug]` no tempo certo.
  - **Coluna da direita, o editor:**
    - veredito (com a legenda da escala), título curto (até 140), explicação (até 1500) e fontes (lista de título e URL, com
      adicionar e remover; URL validada);
    - painel "Rascunho da IA", com veredito, explicação, fatos atômicos e fontes, e os botões "Usar rascunho" e
      "Rechecar com IA";
    - campo de nota interna.
  - Botões por estado:
    - `checking`: "Enviar para revisão", que exige veredito, título, explicação e pelo menos uma fonte, salvo em `sem_dados`.
    - `review`: "Aprovar e publicar", só se `reviewer` ≠ `assignee` (o chefe pode publicar sozinho, e o evento registra isso), e
      "Devolver", com nota obrigatória.
    - `published`: "Corrigir", que pede uma nota pública e gera evento `corrected` público. Mudar o veredito exige essa nota.
  - Trilha de auditoria embaixo, com todos os eventos.
  - Salvamento com controle de versão: o PATCH manda o `rev` lido. Se outro editor salvou antes, a resposta é 409 com a versão
    atual, e a tela avisa sem sobrescrever.
- **`/editor/redes`, contas e coleta.**
  - Pessoas e contas: criar, editar e desativar. Por conta: modo, último poll e último erro.
  - Caixa "Enviar post por link" (URL, pessoa e texto opcional).
  - Lista dos últimos posts com status, para ver erro de transcrição ou extração e pedir de novo.
- **Painel** no topo da redação:
  - checagens publicadas hoje;
  - mediana de tempo entre a captura do post e a publicação;
  - fila por status;
  - taxa de concordância IA × redação (veredito publicado igual ao `ai_verdict`), que mede a qualidade da IA.

### 2.3 API do editor (`app/api/redacao/**`, sempre com `requireEditorIdentity`, `no-store`)
- `GET /api/redacao/fact-checks?status=&person=&q=&since_rev=`
- `GET/PATCH /api/redacao/fact-checks/[id]`, com `action` para transições
  (`assign`, `submit`, `return`, `publish`, `correct`, `discard`, `reopen`, `recheck`, `note`).
- `POST /api/redacao/fact-checks/[id]/merge`, para juntar com outra checagem.
- `GET/POST /api/redacao/people`, `PATCH /api/redacao/people/[id]` e o mesmo para `accounts`.
- `GET/POST /api/redacao/posts` (`POST` é o envio por link) e `POST /api/redacao/posts/[id]/retry`.
- `GET /api/redacao/stats`.
- `GET/POST/PATCH /api/redacao/editors`, só para chefe.

As transições ficam numa máquina de estados pura (`lib/factcheck-flow.ts`), testada:

```
triage → checking (assign) | discarded (discard)
checking → review (submit) | triage (unassign) | discarded
review → published (publish; reviewer ≠ assignee ou chefe) | checking (return, com nota)
published → published (correct, nota pública obrigatória)
discarded → triage (reopen)
```

Na publicação, `slug` é gerado do título (`slugify`, único com sufixo numérico), e `published_at` é gravado na primeira vez.

## 3. Site público

- **`/checagens`:** as checagens publicadas mais recentes, com filtro por candidato, veredito, plataforma e tema, e paginação
  por cursor.
- **`/checagens/[slug]`:**
  - selo do veredito, título, afirmação, quem disse, explicação e fontes;
  - todas as ocorrências (plataforma, data, link original, link do arquivo e "apagado pelo autor" quando for o caso);
  - correções (eventos públicos) e data de publicação e de atualização;
  - link para a metodologia e botão de compartilhar;
  - JSON-LD `ClaimReview`, com `claimReviewed`, `itemReviewed` (`Claim`, `author` `Person`, `appearance` com as URLs e
    `firstAppearance`), `reviewRating` (`ratingValue` de 1 a 5 pela escala, `alternateName` igual ao rótulo do veredito,
    `bestRating` 5 e `worstRating` 1), `author` `Organization` e `datePublished`;
  - imagem OG própria, com o veredito em destaque.
- **`/candidatos/[id]`:** perfil (foto, partido), contagem por veredito e lista das checagens publicadas da pessoa.
- **`/metodologia`:** como funciona (IA mais revisão humana em duas etapas), a escala de vereditos, o critério de seleção
  (checabilidade, alcance e dano), a política de correções, a imparcialidade (mesmos critérios para todos) e o compromisso com
  fontes públicas.
- Nada que não seja `published` aparece. Os campos internos (`ai_*`, `assignee`, `reviewer`, notas, prioridade) nunca saem.
- As páginas públicas leem com cache curto (60 s, ISR ou cache em memória), como as outras páginas públicas do site.
- A home ganha uma seção "Checagens recentes", com as 6 últimas publicadas, sem mudar o resto da home.

## 4. Fora do escopo por agora
- Coleta de X, Instagram, Facebook e TikTok sem link da redação, que exige API paga ou um contrato com a Apify. O coletor genérico
  fica pronto para quando houver chave.
- Detecção de imagem manipulada ou deepfake.
- Ligar o pipeline do debate à memória de checagens em tempo real. Por enquanto a memória só lê `claims`; o debate de sexta não muda.
