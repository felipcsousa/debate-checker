# Torcida + mini chat — plano

Prazo: hoje, 20h. Escopo enxuto, polling (sem WebSocket/SSE), Redis já existente (`getRedis()` em `apps/web/src/lib/redis.ts`).

## Peças compartilhadas (já existem)

- `apps/web/src/lib/visitor.ts` — `visitorId()` (cliente): UUID v4 estável por navegador em localStorage.
- `apps/web/src/lib/audience.ts` — `VISITOR_ID_RE` (servidor e cliente).
- `apps/web/src/lib/ratelimit.ts` — `allowRate(key, limit, windowS)`: janela fixa no Redis.
- `apps/web/src/lib/http.ts` — `json`, `fail`, `readBody`, `requireEditor` (header `x-editor-token`), `clientIp(req)`.
- `apps/web/src/lib/feed.ts` — `getPublicDebateCached(slug)` → `Debate | null` (tem `id`, `status`, `candidates: {id,name,color,photo_url?}[]`).
- `apps/web/src/lib/validate.ts` — `SLUG_RE`.
- Modelo de rota: `apps/web/src/app/api/debates/[slug]/presence/route.ts` (checa `sec-fetch-site: cross-site` → 403, content-type JSON → 415, content-length, `runtime = "nodejs"`, try/catch → 503).
- Modelo de teste com Redis: `apps/web/src/lib/presence.test.ts` (pula sem `TEST_REDIS_URL`). Testes rodam com `pnpm --filter web test` (tsx --test src/lib/*.test.ts).

Debate "aberto" para escrita = `status` `idle` ou `live`. Em `ended`/`stopping` tudo vira só leitura (POST → 409 "Debate encerrado.").

## Contrato 1 — Torcida

Opções = `debate.candidates[].id` + `"undecided"` ("Ainda não decidi").

`GET /api/debates/[slug]/support?visitorId=<uuid>` (visitorId opcional)
→ `200 { counts: Record<string, number>, total: number, mine: string | null }`
  - `counts` sempre tem uma chave por opção válida (0 se ninguém).
  - `mine` só se `visitorId` válido foi informado.
  - Contagens com cache em memória de 2 s por debate (ver `presence.ts`); `mine` sempre fresco (HGET).

`POST /api/debates/[slug]/support` body `{ visitorId, choice }` (choice = opção válida, ou `null` para retirar o voto)
→ `200 { counts, total, mine }` (já com o voto aplicado, sem cache)
→ 400 opção/visitante inválido, 409 encerrado, 429 rate limit, 503 Redis fora.

Redis:
- `support:{debateId}:votes` HASH visitorId → choice
- `support:{debateId}:counts` HASH choice → n
- Troca atômica via script Lua (HGET antigo, HSET/HDEL novo, HINCRBY -1/+1). Mesmo voto repetido = no-op.
- TTL 30 dias nas duas chaves (renovado em cada voto).

Anti-abuso: `allowRate("support:ip:<ip>", 20, 60)` e `allowRate("support:v:<visitorId>", 10, 60)`. Ninguém vota duas vezes com o mesmo visitorId; trocar de lado move o voto.

Lib: `apps/web/src/lib/support.ts` (funções puras de Redis, testáveis). Rota: `apps/web/src/app/api/debates/[slug]/support/route.ts`. Teste: `apps/web/src/lib/support.test.ts` (Redis, skip sem TEST_REDIS_URL).

## Contrato 2 — Chat

Tipo (exportar de `apps/web/src/lib/chat.ts`):
```ts
export interface ChatMessage { id: number; nick: string; text: string; at: number /* ms epoch */ }
export const NICK_MIN = 2, NICK_MAX = 20, TEXT_MAX = 200;
```

`GET /api/debates/[slug]/chat?after=<id>` (after opcional, default 0)
→ `200 { messages: ChatMessage[] /* ordem crescente de id, só id > after, no máx. 50 últimas */, deleted: number[] /* ids apagados recentemente */, open: boolean }`
  - Leitura com cache em memória de 1 s por debate (lista inteira), filtro de `after` em memória.

`POST /api/debates/[slug]/chat` body `{ visitorId, nick, text }`
→ `200 { message: ChatMessage }`
→ `400 { error, reason }` com `reason` ∈ `"nick"` (tamanho/caracteres), `"text"` (vazio/grande), `"blocked"` (palavrão/link — mensagem genérica "Mensagem bloqueada pelo filtro.")
→ 409 encerrado, `429 { error, retryAfterS }` rate limit, 503.
  - Nick: trim, colapsa espaços, só letras (com acento), números, espaço, `_`, `-`, `.`; 2–20 chars. Nick também passa pelo filtro.
  - Texto: trim, colapsa espaços/quebras, 1–200 chars, remove caracteres de controle/zero-width.
  - Rate limit: `allowRate("chat:v:<visitorId>", 1, 3)` (1 a cada 3 s), `allowRate("chat:ip:<ip>", 30, 60)`.
  - Mensagem idêntica à anterior do mesmo visitante em 30 s → 400 reason "text" "Mensagem repetida." (chave `chat:{id}:last:{visitorId}` com EX 30).

`DELETE /api/debates/[slug]/chat?id=<id>` com `requireEditor` → `204`.

Redis:
- `chat:{debateId}:seq` INCR → id
- `chat:{debateId}:msgs` LIST de JSON (LPUSH + LTRIM 0 199)
- `chat:{debateId}:deleted` LIST de ids (LPUSH + LTRIM 0 99); DELETE também faz LREM da mensagem.
- TTL 7 dias em tudo.

Filtro: `apps/web/src/lib/profanity.ts` — `checkText(s: string): { ok: true } | { ok: false }`, determinístico:
- normaliza: minúsculas, NFD sem acentos, leetspeak (0→o 1→i 3→e 4→a 5→s 7→t @→a $→s), remove pontuação/espaços *entre letras isoladas* (p.o.r.r.a, p o r r a), colapsa letras repetidas (porraaaa → pora; compare contra lista também colapsada).
- lista PT-BR de palavrões/ofensas/slurs (raízes + variações comuns), checada por palavra inteira/prefixo de raiz para evitar falso positivo (ex.: "computador" não pode bater em "puta"; "cuidado" não bate em "cu").
- bloqueia links/URLs (http, www., domínio.tld) e @menções a sites.
- Testes em `apps/web/src/lib/profanity.test.ts` (sem Redis): positivos com variações e negativos de falso positivo.

Lib Redis: `apps/web/src/lib/chat.ts`. Rota: `apps/web/src/app/api/debates/[slug]/chat/route.ts`.

## Contrato 3 — Interface (Opus)

Cliente consome os contratos acima. Requisitos:
- Página continua cabendo numa única dobra, como hoje (desktop e TV mode intactos; mobile ok).
- Colapsável: o visitante liga/desliga torcida+chat; preferência em localStorage (try/catch). Desligado = nada de polling.
- Polling só com aba visível e com o módulo visível/aberto: torcida a cada ~15 s, chat a cada ~3 s com `after`.
- Nick salvo em localStorage. Se houver token de editor (`localStorage["debate_editor_token"]`), mostra "apagar" em cada mensagem (DELETE com `x-editor-token`).
- Erros 400/429 com aviso inline curto; 503 → módulo some discretamente ("indisponível").
- Linguagem: torcida não é pesquisa — deixar claro.
- Arquivos: `apps/web/src/lib/useSupport.ts`, `apps/web/src/lib/useChat.ts`, componentes em `apps/web/src/components/public/`, CSS em `apps/web/src/styles/public/` (seguir tokens `--pv-*` existentes), integração em `apps/web/src/components/DebateView.tsx`.
