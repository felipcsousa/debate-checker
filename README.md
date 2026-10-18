# Checagem ao vivo de debates

Site público com o player do YouTube do debate e, ao lado, transcrição ao vivo, checagem de fatos com
fontes e placar de qualidade das respostas. O processamento roda uma vez só, num **worker** no Mac;
os visitantes só leem o feed (cacheado na Cloudflare).

- **Site:** https://web-0e6d74-debate.guaracloud.com
- **Hospedagem:** Guará Cloud, projeto `debate` — serviço web `web-0e6d74`, Postgres `postgres-d61532`.
  O deploy é automático a cada push na `main`.
- **Detalhes de arquitetura:** [PLAN.md](PLAN.md)

```
apps/web      Next.js: página pública /d/<slug>, painel do editor /editor, API
apps/worker   captura (yt-dlp + ffmpeg) → AssemblyAI streaming → IA (OpenRouter) → Postgres
packages/shared  tipos e helpers comuns
db/schema.sql    schema (idempotente: `pnpm db:migrate`)
```

## Pré-requisitos (no Mac do worker)

- Node 22+ e pnpm 10: rode `pnpm install` na raiz.
- `ffmpeg` e `yt-dlp` (Homebrew). Atualize o yt-dlp no dia, porque o YouTube muda com frequência:
  `brew upgrade yt-dlp`.
- CLI `guara` logada (`guara whoami`).
- Um `.env` na raiz, copiado de [.env.example](.env.example), com estas variáveis:
  - `DATABASE_URL`: aponta para o túnel local, em `localhost:5433`.
  - `ASSEMBLYAI_API_KEY`
  - `OPENROUTER_API_KEY`: precisa ter crédito.
  - `MODEL_FAST`: hoje `anthropic/claude-haiku-5.5`.
  - `MODEL_FACTCHECK`: hoje `deepseek/deepseek-v4.1-flash`, que cita fontes reais com o plugin web.
  - `MODEL_DECISION`: opcional; o padrão é `typesafe/jev-1.14`, usado para identificar quem fala.
  - `EDITOR_TOKEN`: senha do painel do editor (a mesma configurada no serviço web da Guará).

## Roteiro do dia do debate

Debate de hoje: **Band, 18/10/2026, 20h** (horário de Brasília), Lula × Flávio Bolsonaro.
- Slug: `band-2turno-2026`
- Vídeo: [`Gqc1rQtzWUk`](https://www.youtube.com/watch?v=Gqc1rQtzWUk), live agendada no canal Band Jornalismo.
- Página pública: https://web-0e6d74-debate.guaracloud.com/d/band-2turno-2026
- Editor: https://web-0e6d74-debate.guaracloud.com/editor/band-2turno-2026

### 1. Até 19h

1. Deixe o Mac na tomada, com a tampa aberta e uma internet estável.
2. Abra o túnel até o Postgres e deixe esse terminal aberto. Se cair, rode de novo.
   ```bash
   guara proxy -p debate -s postgres-d61532 --local-port 5433 -y
   ```
   A Guará aceita no máximo **5 sessões** de proxy ao mesmo tempo. Não deixe `next dev` local nem
   outros workers ligados.
3. Teste a captura de áudio (não usa banco nem chaves):
   ```bash
   pnpm --filter worker dry-run -- --source "https://www.youtube.com/watch?v=Gqc1rQtzWUk" --seconds 15
   ```
   Antes da live começar, o teste falha com "This live event will begin in…". Isso é normal.
4. No editor, confira as configurações do debate:
   - vídeo e fonte do áudio;
   - candidatos (Lula PT 13, Flávio Bolsonaro PL 22);
   - **Início previsto**, que alimenta a contagem regressiva da página pública.

### 2. Ligar o worker

Em outro terminal, ligue o worker em modo loop. Ele espera até algum debate ficar com status `live`.
```bash
caffeinate -i pnpm --filter worker start
```
O `caffeinate` impede o Mac de dormir. Para encerrar, use Ctrl+C. O status do debate não muda quando
o worker é interrompido, e ele retoma de onde parou quando é ligado de novo.

### 3. Quando a transmissão começar

1. No editor, clique em **Iniciar**. Em até ~10 s, o painel deve mostrar "Worker ativo".
2. **Dê play no vídeo do editor.** O offset é calibrado sozinho pela ponta ao vivo, e o painel mostra
   "offset atual: N s".
   - Se o offset não aparecer, clique em **Calibrar pela ponta ao vivo**.
   - Para um ajuste fino, pause numa frase conhecida, ative **Calibrar aqui** e clique na mesma frase
     na lista.
3. Na página pública, clique num horário de uma fala. O player tem que ir para o momento em que ela
   foi dita.

### 4. Durante o debate

No editor, selecione uma fala com ↑/↓ e use as teclas abaixo para corrigir quem fala.

| Tecla | Efeito |
|-------|--------|
| `1` / `2` | Atribui a fala ao candidato 1 / 2 |
| `3` | Atribui ao terceiro participante, quando existir |
| `M` | Mediador |
| `O` | Outro |
| `0` ou Backspace | Limpa a correção |
| Shift + tecla | Mapeia o rótulo de voz inteiro do transcritor (vale para as próximas falas) |
| Esc | Volta a seguir a fala mais recente |

- Checagens erradas podem ser editadas ou ocultadas no painel.
- Intervalos comerciais, anúncios e vinhetas são marcados pela IA como `intervalo`. Eles somem da
  transcrição pública e não entram no placar.

### 5. No fim

Clique em **Parar** no editor. O worker fecha a transcrição, termina as análises pendentes e marca o
debate como encerrado. Depois, encerre o worker com Ctrl+C e feche o túnel.

## Problemas comuns

| Sintoma | Causa e solução |
|---------|-----------------|
| `SESSION_LIMIT_EXCEEDED` no túnel | Há mais de 5 sessões abertas. Feche `next dev` locais e workers antigos. O pool do worker usa até 3 conexões (`PG_POOL_MAX`). |
| yt-dlp com 403/429 | Rode `brew upgrade yt-dlp`. O worker já tenta vários clientes do YouTube. |
| "Worker parado" no editor | O túnel caiu ou o worker morreu. Religue os dois; o worker retoma. |
| OpenRouter 402 | Acabou o crédito. Recarregue em openrouter.ai. |
| Falas atribuídas à pessoa errada | Corrija no editor com as teclas acima. Use Shift+tecla para fixar o rótulo de voz inteiro. |
| Horários levam ao começo do vídeo | O offset está em 0. Dê play no vídeo do editor ou use "Calibrar pela ponta ao vivo". |

## Desenvolvimento

```bash
pnpm install
pnpm typecheck
pnpm --filter worker test
pnpm --filter web dev          # usa o mesmo .env (consome 1 sessão do túnel)
pnpm db:migrate                # aplica db/schema.sql (idempotente)
```

Para testar sem gastar muito, crie um debate de teste no editor com um vídeo curto ou um trecho:
use "Início da captura" e `pnpm --filter worker once -- --slug <slug>`. Encerre com Ctrl+C quando
tiver visto o suficiente.
