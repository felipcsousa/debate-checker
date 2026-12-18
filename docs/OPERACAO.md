# Checagem ao vivo de debates

Site público com o player do YouTube do debate e, ao lado, transcrição ao vivo, checagem de fatos com
fontes e placar de qualidade das respostas. O processamento roda uma vez só, num **worker** no Mac;
os visitantes só leem o feed (cacheado na Cloudflare).

- **Site:** https://www.debates.cc (`debates.cc` redireciona para `www`; o endereço antigo
  https://web-0e6d74-debate.guaracloud.com continua funcionando)
- **Hospedagem:** Guará Cloud, projeto `debate` — serviço web `web-0e6d74`, Postgres `postgres-d61532`.
  O deploy é automático a cada push na `main`.
- **Domínio e CDN:** zona `debates.cc` na Cloudflare (CLI `cf`). Veja [Cloudflare](#cloudflare).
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

Debate de hoje: **TV Globo, 23/10/2026, logo após o Jornal Nacional (~21h30)** (horário de Brasília),
Lula × Flávio Bolsonaro, mediação de César Tralli.
- Slug: `globo-2turno-2026`
- Transmissão fora do YouTube: [página ao vivo do g1](https://g1.globo.com/politica/eleicoes/2026/ao-vivo/debate-globo-segundo-turno.ghtml).
  O ID do vídeo da Globo só aparece quando a live começa (antes disso a página tem `VIDEO_ID = 0`).
- Página pública: https://www.debates.cc/d/globo-2turno-2026
- Editor: https://www.debates.cc/editor/globo-2turno-2026

**Player.** "Vídeo da Globo" (ID ou URL do Globoplay/g1) usa o player oficial da Globo embutido; se ele falhar,
cai para o YouTube (quando houver vídeo) e por fim para o **modo segunda tela** (sem vídeo, com o "Link para
assistir"). O seletor "Player" no editor força Globo, YouTube ou segunda tela para todos; o espectador também
pode trocar a fonte na linha sob o vídeo. No player da Globo não há calibração pela ponta ao vivo: use
"Calibrar aqui" numa frase conhecida.

**Fonte do áudio.** Use `https://globoplay.globo.com/v/<id>/` (a página do g1 não serve: ela lista vários vídeos).
O yt-dlp não marca a live da Globo como ao vivo; o worker detecta pela playlist HLS (sem `#EXT-X-ENDLIST`) e
o log mostra "tratando como AO VIVO". Se aparecer "fonte resolvida: vídeo gravado" numa live, pare e troque a fonte.

### 1. Até 20h30

1. Deixe o Mac na tomada, com a tampa aberta e uma internet estável.
2. Abra o túnel até o Postgres e deixe esse terminal aberto. Se cair, rode de novo.
   ```bash
   guara proxy -p debate -s postgres-d61532 --local-port 5433 -y
   ```
   A Guará aceita no máximo **5 sessões** de proxy ao mesmo tempo. Não deixe `next dev` local nem
   outros workers ligados.
3. Teste a captura de áudio (não usa banco nem chaves):
   ```bash
   pnpm --filter worker dry-run -- --source "https://globoplay.globo.com/v/11072254/" --seconds 15
   ```
   Esse é um bloco gravado do debate da Globo de 2022; serve para testar o caminho Globo antes da live.
   Quando a live começar, repita com o ID dela: o dry-run deve dizer "AO VIVO".
4. No editor, confira as configurações do debate:
   - vídeo da Globo, fonte do áudio, player e link para assistir;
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

## Cloudflare

A zona `debates.cc` fica na nossa conta Cloudflare, na frente da Cloudflare da Guará.

**DNS**
- `www` é um CNAME **com proxy** para `web-0e6d74-debate.guaracloud.com` (domínio customizado na Guará).
- A raiz `debates.cc` é um registro A de espera (`192.0.2.1`, com proxy), usado só para o redirect.
  A Guará não aceita domínio raiz.

**Configurações da zona**
- SSL Full (strict).
- HTTPS sempre e TLS 1.2 ou superior.
- HTTP/3, Brotli e Early Hints.
- Browser Cache TTL respeitando a origem.
- Always Online.

**Regras**
| Fase | Regra |
|------|-------|
| Redirect | `debates.cc/*` → `https://www.debates.cc/*` (301, mantém a query string) |
| Cache | `/api/*` e `/editor*`: sem cache |
| Cache | `/` (home), `/f/*` (feed `.js`) e `/d/*` (páginas): cache na borda respeitando o `s-maxage` da origem (2 s no live, 10 s no snapshot, 30 s no HTML em ISR); query string fora da chave de cache, para `?qualquercoisa` não furar o cache |
| Cache | `/_next/static/*` e `/candidates/*`: respeita a origem (imutável) |
| WAF | Bloqueia métodos de escrita fora de `/api/` |
| WAF | Bloqueia sondagens comuns (`/.env`, `/.git`, `wp-admin` etc.) |
| Rate limit | `/api/*`: 100 requisições a cada 10 s por IP, com bloqueio de 10 s |

Na Guará, `PUBLIC_BASE_URL=https://www.debates.cc` define os links absolutos usados no OG, no
canonical e nos links de compartilhamento.

Para limpar o cache depois de algo urgente (o HTML expira sozinho em 30 s):
```bash
cf cache purge -z debates.cc --body '{"purge_everything":true}'
```

## Desenvolvimento

O indicador na página do debate usa presença **no site**, independente do `live_viewers` do
YouTube. Cada navegador envia um heartbeat a cada ~30 s enquanto a aba está visível; várias
abas compartilham o identificador e contam uma vez. Presenças sem atualização expiram em 90 s.
É uma aproximação por navegador, não uma identificação de pessoas únicas.

Antes do horário cadastrado em `starts_at`, o selo mostra uma curva simulada de 280 a 1.420
"aguardando" nas seis horas anteriores. No horário previsto (ou ao iniciar antes pelo editor),
passa a "assistindo"; a simulação continua até 1.499. A partir de **1.500 visitantes ativos no
site**, exibe a contagem real; se cair abaixo do corte ou ficar indisponível, retorna à curva.
O selo some ao encerrar. Os parâmetros ficam em `apps/web/src/lib/audience.ts`.

A presença fica no Redis (um sorted set por debate, `presence:<id>`), sem tocar no Postgres nem
nas revisões do feed: defina `REDIS_URL` no serviço web (serviço `redis-e53d29` na Guará). Sem
Redis, o contador mostra só a simulação. O teste de presença só roda com `TEST_REDIS_URL`:
`TEST_REDIS_URL=redis://127.0.0.1:6379 pnpm --filter web test`.

```bash
pnpm install
pnpm typecheck
pnpm --filter web test
pnpm --filter worker test
pnpm --filter web dev          # usa o mesmo .env (consome 1 sessão do túnel)
pnpm db:migrate                # aplica db/schema.sql (idempotente)
```

Para testar sem gastar muito, crie um debate de teste no editor com um vídeo curto ou um trecho:
use "Início da captura" e `pnpm --filter worker once -- --slug <slug>`. Encerre com Ctrl+C quando
tiver visto o suficiente.
