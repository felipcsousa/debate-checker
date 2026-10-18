# Worker — checagem ao vivo de debates

Processo único: captura de áudio (yt-dlp + ffmpeg) → AssemblyAI Universal Streaming (v3, WebSocket,
diarização) → montador de segmentos → Postgres → análise por IA (OpenRouter). Veja `PLAN.md` (seção Worker).

## Requisitos
Node 22+, pnpm, `ffmpeg` e `yt-dlp` no PATH (para o YouTube o yt-dlp também usa `deno`/`node` como runtime JS),
Postgres com `db/schema.sql` aplicado (`pnpm db:migrate` na raiz).

## Rodar local
```bash
pnpm install                       # na raiz
cp .env.example .env               # preencha as chaves e os modelos (a raiz é lida automaticamente)
pnpm --filter worker start         # loop: a cada 3 s procura debates com status 'live'
pnpm --filter worker run once -- --slug teste            # força um debate (ignora o status; não o altera)
pnpm --filter worker run once -- --slug teste --resume   # continua de onde parou em vez de recomeçar
pnpm --filter worker test          # testes do segmentador (node:test via tsx)
pnpm --filter worker typecheck
```
O loop também reconhece `stopping` (encerra limpo e grava `ended`) e retoma sozinho após reinício
(`live_audio_ms`/último segmento). No `once`, Ctrl-C encerra limpo.

## Variáveis
| Variável | Descrição |
|---|---|
| `DATABASE_URL` | Postgres |
| `ASSEMBLYAI_API_KEY` | chave AssemblyAI (header `Authorization`, sem `Bearer`) |
| `OPENROUTER_API_KEY` | chave OpenRouter |
| `MODEL_FAST` | qualidade, extração e atribuição de falante (JSON mode) |
| `MODEL_FACTCHECK` | checagem; recebe o plugin web do OpenRouter |
| `ASSEMBLYAI_SPEECH_MODEL` | padrão `universal-3-6-pro` (32 idiomas, inclui português, suporta `speaker_labels`) |
| `ASSEMBLYAI_LANGUAGE_CODES` | padrão `pt`; vazio = code-switching automático |
| `ASSEMBLYAI_MAX_SPEAKERS` | padrão `5` (1–10; limite rígido: excedentes são fundidos); vazio/0 desliga |
| `WEB_SEARCH_ENGINE` | opcional: `native`, `exa`, `parallel`... (padrão do OpenRouter) |
| `YTDLP_COOKIES_FILE`, `YTDLP_EXTRA_ARGS` | cookies / argumentos extras do yt-dlp |
| `YTDLP_COOKIES_FROM_BROWSER` | opcional: navegador cujo login o yt-dlp usa (`--cookies-from-browser <valor>`; ex.: `chrome`, `safari`, `firefox`, `chrome:Profile 1`) |
| `ASSEMBLYAI_STALL_S` | segundos de áudio enviado sem nenhum evento do AssemblyAI até fechar e reconectar (padrão `30`) |
| `ASSEMBLYAI_ENDPOINT`, `OPENROUTER_BASE_URL` | sobrescrevem as URLs (usados pelo mock) |

## Decisões a partir da documentação
- AssemblyAI: `wss://streaming.assemblyai.com/v3/ws?sample_rate=16000&encoding=pcm_s16le&speech_model=universal-3-6-pro&speaker_labels=true&max_speakers=N&language_codes=["pt"]`;
  áudio em quadros binários de 50 ms; fim com `{"type":"Terminate"}` e espera de `Termination`.
  Eventos `Turn` (`end_of_turn`, `words[].start/end` em ms, `words[].speaker` só em palavras finais, `speaker_label`
  do turno; `PENDING`/`UNKNOWN` para falas curtas são tratados como "continua o falante anterior").
  `SpeakerRevision` é recebida e ignorada (segmentos já gravados não são reescritos).
  `universal-streaming-multilingual` também funciona (`ASSEMBLYAI_SPEECH_MODEL`), com `format_turns=true` automático.
- OpenRouter: `POST /api/v1/chat/completions`; saídas estruturadas dos modelos rápidos com `response_format: {"type":"json_object"}`
  (se o modelo recusar, cai para texto livre) e validação zod com uma tentativa de reparo; checagem com
  `plugins: [{"id":"web","max_results":5}]` e fontes lidas de `choices[0].message.annotations[].url_citation`.
  Fontes que o modelo citar e que não estejam nas anotações são descartadas; sem fonte → `sem_dados`.
- Quando o diarizador reinicia a sessão (reconexão do AssemblyAI ou restart do worker com segmentos já gravados), os rótulos recomeçam
  em A/B...; por isso os rótulos são prefixados pela sessão: a 1ª usa o rótulo puro (`A`), as seguintes `2:A`, `3:A`...
  O editor vê esses rótulos e mapeia cada um para a pessoa.
- Fonte AO VIVO: se o ffmpeg reconecta ou o worker reinicia, o relógio de áudio avança pela duração real da lacuna (relógio de parede;
  no restart, medido desde o último `worker_heartbeat`, ±2 s), para os tempos continuarem batendo com o vídeo. Vídeo gravado retoma pela posição.
- Escritas no banco tentam de novo com backoff (1, 2, 4, 8, 15 s... ~60 s no total) mantendo a ordem dos segmentos; `live_text`/heartbeat
  são descartados se falharem. O pool do `pg` descarta conexões mortas e reconecta sozinho.
- Análise: limitadores separados (análise rápida 4, checagem 4), prazo de 120 s por afirmação (estourou → `error`), atribuição de falante
  fora do caminho crítico (30 s de timeout). A cada 15 s (e ao iniciar) uma varredura reenfileira o que ficou órfão
  (claims `checking`/`pending`, segmentos `pending`, e segmentos `skipped` longos cujo falante virou candidato após o editor corrigir o mapa).

## Testar com um vídeo gravado do YouTube
1. Sem chaves, só a captura: `pnpm --filter worker dry-run -- --source "https://www.youtube.com/watch?v=VIDEO" --seconds 10 --start 5`
   (também aceita caminho de arquivo local). Conta bytes de PCM; esperado ≈ 32000 bytes/s.
   Se o YouTube pedir login ("not a bot"), o worker tenta clientes alternativos (`web_embedded`...);
   persistindo, exporte cookies e use `YTDLP_COOKIES_FILE`.
2. Pipeline completo: crie um debate (via site/editor ou SQL) com `source_url` do vídeo, `source_start_s`, candidatos, e rode
   `pnpm --filter worker run once -- --slug <slug>`. O vídeo é lido em tempo real (`-re`); `offset_s` é gravado como `source_start_s`.
3. Sem chaves, com serviços simulados: `pnpm --filter worker mock` num terminal e, noutro, exporte
   `ASSEMBLYAI_ENDPOINT=ws://localhost:8787/v3/ws OPENROUTER_BASE_URL=http://localhost:8787/api/v1` mais chaves/modelos fictícios.

## Garantias com o editor
O worker nunca sobrescreve o editor: claims só mudam se `status IN ('pending','checking') AND NOT edited_by_editor`;
`speaker_map` da IA é `INSERT ... ON CONFLICT DO NOTHING`; em `debates` só atualiza colunas pontuais
(`live_*`, `worker_heartbeat`, `offset_s` só se ainda 0, `status='ended'` só se ainda `live/stopping`).

## Rodando no Mac no dia do debate
O worker roda no seu Mac e grava no Postgres da Guará Cloud por um túnel local (`guara proxy`).

1. Uma vez: `guara login`; `pnpm install`; `brew install ffmpeg yt-dlp`. No `.env` da raiz, `DATABASE_URL` deve apontar para o túnel
   (`postgres://USUARIO:SENHA@localhost:5433/NOME`) e as chaves/modelos preenchidos.
2. No dia: conecte o Mac na tomada, e rode
   ```bash
   apps/worker/scripts/run-mac.sh
   ```
   O script (a) mantém `guara proxy --project debate --service postgres --local-port 5433 -y` em background, religando se cair;
   (b) espera a porta 5433 responder; (c) roda `pnpm start` sob `caffeinate -dimsu` (o Mac não dorme), reiniciando o worker se sair com erro;
   (d) Ctrl+C encerra tudo (o worker fecha o pipeline com calma; o status do debate não muda).
3. Configurável por ambiente: `GUARA_PROJECT` (debate), `GUARA_SERVICE` (postgres), `GUARA_LOCAL_PORT` (5433),
   `WAIT_PORT_TIMEOUT_S` (120), `RESTART_DELAY_S` (3). Ex.: `GUARA_LOCAL_PORT=5434 apps/worker/scripts/run-mac.sh` (ajuste o `DATABASE_URL` junto).
4. YouTube pedindo login ("Sign in to confirm you're not a bot")? Use a sessão do seu navegador:
   `YTDLP_COOKIES_FROM_BROWSER=chrome apps/worker/scripts/run-mac.sh` (ou `safari`, `firefox`, `chrome:Profile 1`).
   Teste antes: `YTDLP_COOKIES_FROM_BROWSER=chrome pnpm --filter worker dry-run -- --source "<url>" --seconds 10`.
   No macOS o primeiro uso pode pedir acesso ao Keychain/disco para o terminal.
5. Se o túnel cair por alguns segundos, o worker segue: escritas ficam em retentativa (~60 s) e o loop volta sozinho. Se o worker reiniciar
   no meio de uma live, ele retoma (`live_audio_ms`/último segmento), com os rótulos de falante em sessão nova (`2:A`...) e o relógio
   avançado pela lacuna.
