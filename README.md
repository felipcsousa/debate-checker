# Checagem ao vivo de debates

Site público que acompanha um debate político **ao vivo** e publica, em tempo quase real, transcrição por falante, checagem de afirmações com fontes e um placar de qualidade das respostas.

**Demo:** [debates.cc](https://www.debates.cc) · **Stack:** TypeScript, Next.js (App Router), Node.js, PostgreSQL, pnpm workspace, AssemblyAI Streaming, OpenRouter, yt-dlp/ffmpeg, Cloudflare.

## O problema

Debates ao vivo são longos e difíceis de acompanhar com contexto. Este projeto transforma o áudio do debate em um feed público legível: quem falou o quê, quais afirmações verificáveis foram feitas, qual veredito cada uma recebeu e quais fontes sustentam a checagem — tudo sincronizado com o player do YouTube e revisável por um editor humano.

## Como funciona

```text
YouTube / arquivo local
        │  yt-dlp + ffmpeg
        ▼
AssemblyAI Universal Streaming ──► segmentos por falante
        │
        ▼
Worker (Node.js)
  ├─ atribuição de falante (modelo rápido)
  ├─ notas de qualidade da resposta (0–10)
  ├─ extração de afirmações verificáveis
  └─ checagem com busca web (modelo de fact-check) ──► PostgreSQL
                                                          │
                       Next.js / API + cache CDN ◄────────┘
                                                          ▼
                         Página pública /d/<slug> + Editor /editor
```

- **Worker** (`apps/worker`): captura o áudio, transcreve em streaming, monta segmentos com sentido, identifica quem fala, pontua a qualidade das falas e checa afirmações com fontes reais.
- **Web** (`apps/web`): página pública com player do YouTube, abas de checagens/transcrição/notas, placar por candidato, contagem de presença e painel do editor para calibrar offset, corrigir falantes, ocultar ou editar checagens.
- **Shared** (`packages/shared`): tipos, schemas e helpers usados pelos dois apps.

## Galeria

![Home do Checagem ao vivo de debates](docs/screenshots/home.png)

![Página pública do debate da Globo, 2º turno de 2026](docs/screenshots/debate.png)

## Funcionalidades

- Transcrição ao vivo com segmentação por falante e timestamps clicáveis.
- Checagem de fatos com veredito, explicação neutra e links para fontes.
- Pontuação de qualidade por resposta (respondeu, clareza, evasão, ataque pessoal).
- Placar público calculado no cliente, com correção de falante refletindo no placar em tempo real.
- Painel do editor com atalhos de teclado para atribuição de falantes, ajuste de offset e moderação de checagens.
- Feed incremental por `rev`/`since`, cache na borda e polling pausado quando a aba fica oculta.
- Página de presença do site e modo gravado para vídeos fora do YouTube.

## Estrutura

```text
apps/web          Next.js: páginas públicas /d/[slug], /f/[slug], editor e API
apps/worker       captura (yt-dlp + ffmpeg) → transcrição → IA → Postgres
packages/shared   tipos e helpers compartilhados (@debate/shared)
db/schema.sql     schema Postgres idempotente (pnpm db:migrate)
docs/             plano, redesign e runbook de operação
```

## Rodando localmente

Pré-requisitos: Node 22+, pnpm 10, PostgreSQL, `ffmpeg` e `yt-dlp`.

```bash
pnpm install
cp .env.example .env          # preencha as variáveis abaixo
pnpm db:migrate               # aplica db/schema.sql
pnpm typecheck
pnpm --filter web test
pnpm --filter worker test

pnpm --filter web dev         # site + editor
pnpm --filter worker start    # worker em modo loop
pnpm --filter worker once -- --slug <slug>   # processa um debate específico
```

### Variáveis de ambiente principais

| Variável | Uso |
| --- | --- |
| `DATABASE_URL` | Postgres do projeto |
| `ASSEMBLYAI_API_KEY` | transcrição em streaming no worker |
| `OPENROUTER_API_KEY` | chamadas aos modelos de IA |
| `MODEL_FAST`, `MODEL_FACTCHECK`, `MODEL_DECISION` | modelos para análise, checagem e atribuição de falante |
| `EDITOR_TOKEN` | acesso ao painel do editor |

## Exemplos

Capturar alguns segundos de áudio para testar o worker sem gravar no banco:

```bash
pnpm --filter worker dry-run -- --source "https://www.youtube.com/watch?v=<video-id>" --seconds 15
```

Processar um debate específico uma vez:

```bash
pnpm --filter worker once -- --slug <slug>
```

Ler o snapshot público de um debate (usado pela página pública):

```bash
curl -s "https://www.debates.cc/f/globo-2turno-2026/snapshot.js" | jq '.debate | {title, status}'
```

## Decisões de engenharia

- **Processamento separado da leitura:** um worker processa o debate uma vez e grava no Postgres; visitantes leem apenas o feed cacheado, suportando picos de audiência.
- **Transcrição incremental:** parciais atualizam só o texto ao vivo (com throttle); turnos fechados viram segmentos imutáveis e entram na fila de análise.
- **IA com rastreabilidade:** prompts em português pedindo neutralidade, saída JSON validada com Zod e uso das URLs reais retornadas pela busca; o editor pode revisar tudo.
- **Resiliência:** retries com backoff, estados de erro por segmento e heartbeat do worker visível no editor.
- **Testes:** suíte de web e worker em Vitest/TypeScript, com typecheck em todo o monorepo.

## Documentação

- [PLAN.md](PLAN.md) — arquitetura e especificação detalhada do pipeline.
- [docs/OPERACAO.md](docs/OPERACAO.md) — runbook operacional da transmissão.
- [docs/redesign-publico.md](docs/redesign-publico.md) — decisões do redesign da página pública.

## Limitações

- Transcrição, notas e checagens são geradas por IA e podem conter erros; a interface avisa isso de forma permanente e exibe as fontes.
- O placar é uma heurística de qualidade das respostas, não uma avaliação factual do debate.
