# Redesign da página pública `/d/[slug]`

Referência visual: `docs/referencia-visual.webp` (painel de apuração escuro, duelo vermelho × azul,
barra de placar no topo, colunas laterais com cartões). Seguir o espírito: escuro, denso, legível,
números grandes, cores dos candidatos dominando, sem cara de template.

## Layout

### Desktop (≥ 1200px) — app de altura da janela, colunas rolam por dentro
```
┌──────────────────────────────── PLACAR DO DEBATE (duelo) ────────────────────────────────┐
│ [avatar] Candidato 1  PT 13   72   ███████████████|50%|██████████████   64   PL 22 Cand. 2 [avatar] │
│                      "Lula lidera por 8 pontos"            · Ao vivo · 01:12:40 de debate        │
├───────────────────────┬──────────────────────────────────┬───────────────────────┤
│ COLUNA CANDIDATO 1    │  PLAYER YOUTUBE 16:9             │ COLUNA CANDIDATO 2    │
│ filtros: Tudo |       │  ─ faixa "Falando agora" + live_text (ticker) ─           │
│  Checagens | Falas    │  LINHA DO TEMPO: marcadores coloridos por veredito,       │
│ cartões (mais recente │   na cor do candidato em cima/embaixo; clique → seek       │
│  primeiro)            │  MÉTRICAS EM DUELO (barras espelhadas, uma por métrica)    │
│                       │  Tempo de fala (barra espelhada)                          │
│                       │  aviso de IA                                              │
└───────────────────────┴──────────────────────────────────┴───────────────────────┘
```
- Colunas laterais ~ 360–420px; centro flexível.
- Candidato 1 = `candidates[0]` (esquerda), candidato 2 = `candidates[1]` (direita). Se houver 3,
  o terceiro aparece só no placar/métricas (fora do escopo detalhar).

### Tablet (768–1199px)
Placar no topo, player e métricas em seguida, depois as duas colunas lado a lado.

### Celular (< 768px)
Player grudado no topo; placar compacto (dois números + barra) logo abaixo; abas
`[Candidato 1] [Candidato 2] [Placar]`. Sem scroll horizontal.

## Cartões das colunas
Ordenados pelo tempo no vídeo, mais recente em cima. Filtro Tudo | Checagens | Falas.
- **Checagem**: botão de tempo `▶ 12:34` (seekTo + play), selo do veredito (cor + glifo), citação
  literal entre aspas, explicação, "Fontes (n)" expansível com links (target=_blank rel=noopener).
  Pendente → estado "verificando…" com animação discreta.
- **Fala avaliada** (segmento com `quality`): `▶ tempo`, pergunta (se houver, discreta), resumo,
  pílulas: Respondeu? sim/não · Evasão x/10 · Substância x/10 · Clareza x/10 · ⚠ ataque pessoal.
- Novos cartões entram com animação curta (fade/slide), sem pular o scroll se o usuário estiver
  lendo mais abaixo (mostrar "n novos ↑" para voltar ao topo).
- Duplicadas: mostrar como "repetiu afirmação já checada" compacto, linkando ao cartão original.
- Ocultas (`hidden`) não aparecem.

## Placar de debate — fórmulas (calcular no cliente, em `lib/score.ts`)
Por candidato, usando `resolveSpeaker`. Considera só segmentos com `analysis_status = 'done'` e
`quality` não nulo; claims com `status = 'done'`, não ocultas e sem `duplicate_of`.

| Métrica (0–100)     | Cálculo | Peso |
|---------------------|---------|------|
| Veracidade          | média dos vereditos: verdadeiro 1 · impreciso 0,5 · enganoso 0,25 · falso 0; `sem_dados` fica fora | 40 |
| Respostas diretas   | média por fala de `0,5·(answered_question ? 1 : 0) + 0,5·(1 − evasion/10)` | 25 |
| Substância          | média de `substance`·10 (falas sem o campo ficam fora) | 20 |
| Clareza             | média de `clarity`·10 | 10 |
| Respeito            | `100·(1 − fração de falas com personal_attack)` | 5 |

- **Nota do debate** = média ponderada das métricas disponíveis (renormalizar os pesos quando uma
  métrica é nula, ex.: ninguém checado ainda). Nula se nenhuma métrica disponível → mostrar "—".
- Mostrar sob cada métrica a base: "8 checagens", "12 falas".
- **Manchete** do placar: quem lidera a nota do debate e por quantos pontos; diferença < 3 →
  "Empate técnico"; sem dados → "Aguardando as primeiras falas".
- **Tempo de fala**: soma de `end_ms − start_ms` dos segmentos de cada candidato (todos, não só
  analisados), exibido mm:ss e como barra espelhada.
- Um "ⓘ Como calculamos" abre um painel/modal curto explicando as métricas e pesos e o aviso de IA.

## Visual
- Tema escuro por padrão nesta página (fundo quase preto, cartões um tom acima, bordas sutis),
  números tabulares grandes, cores dos candidatos de `candidates[].color` (validar contraste do
  texto sobre elas; escolher texto branco ou preto automaticamente).
- Avatar: `photo_url` se houver; senão iniciais num círculo na cor do candidato.
- Mostrar `party` ao lado do nome quando houver.
- Cores de veredito existentes (verde/vermelho/âmbar/laranja/cinza) com glifos — cuidado para o
  vermelho de "falso" não se confundir com o vermelho de um candidato: usar o selo com glifo e
  rótulo sempre, e cor do candidato só em bordas/acentos.
- Respeitar `prefers-reduced-motion`.
- O aviso "Transcrição, notas e checagens geradas automaticamente por IA. Podem conter erros.
  Confira as fontes." continua visível (rodapé fixo do centro no desktop; topo das abas no celular).
