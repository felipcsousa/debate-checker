# Glossário do domínio

Termos que o código e as conversas de design usam com sentido fixo. O desenho completo da checagem de redes está em `docs/redes.md`; o da análise v2, em `docs/analise-v2.md`.

## Redes sociais

- **Post**: uma publicação de um candidato numa rede, coletada automaticamente ou enviada pela redação. Linha de `social_posts`.
- **Passo**: o trabalho que um post faz numa chamada, escolhido pelo `status` dele: preparação (`new`), mídia (`fetching` e `transcribing`, que são um passo só) e extração (`extracting`).
- **Fila de posts**: o módulo que leva os posts de passo em passo até `done`, `error` ou `ignored`. É dono das tentativas e da espera por transmissões ao vivo. Recebe um *PostStore* e a *memória de checagens* como dependências.
- **PostStore**: o *seam* entre a fila de posts e o banco. Lista os posts com trabalho a fazer e grava mudanças só se o status ainda é o esperado (compare-and-set). Tem dois *adapters*: Postgres (produção) e em memória (testes), presos ao mesmo teste de contrato.
- **PostLifecycle**: o *seam* do resto da vida do post, ao lado do PostStore e com os mesmos dois *adapters* e o mesmo teste de contrato: coleta, edição, apagado e arquivo. É o único lugar, além do PostStore, que escreve em `social_posts` no worker. A **edição** é uma escrita forçada: volta o post para `new` com 0 tentativas de qualquer status, e o compare-and-set do PostStore faz o passo em andamento desistir.
- **Afirmação**: um trecho checável extraído de um post (`ExtractedClaim`).
- **Memória de checagens**: o módulo que decide se uma afirmação é nova ou repete uma checagem (ou uma afirmação de debate) e grava o resultado: cria a checagem em triagem ou anexa uma ocorrência, reabrindo a descartada e atualizando a prioridade na mesma transação. A interface é `place(post, afirmação)`, que devolve `created`, `matched` ou `skip`. É dona do lock que impede dois posts de criarem a mesma checagem; o lock é de processo, porque o worker de redes roda num processo só.
- **ClaimLedger**: o *seam* entre a memória de checagens e o banco (carregar o conjunto de checagens, anexar ocorrência, criar checagem, copiar a afirmação de debate). Dois *adapters*: Postgres e em memória, presos ao mesmo teste de contrato.
- **Checagem**: uma linha de `fact_checks`, o item editorial que a redação conduz de triagem a publicada.
- **Ocorrência**: uma vez em que uma checagem apareceu, num post ou num debate (`claim_occurrences`).
- **Alcance**: o tamanho do público de um post (visualizações; sem elas, os seguidores da conta). A prioridade usa o maior alcance entre as ocorrências.
- **Engajamento**: as interações com um post (visualizações; sem elas, curtidas, compartilhamentos e comentários). Só aparece na fila da redação; não entra na prioridade. Não confundir com alcance.
- **Redação**: a equipe editorial e o backoffice em `apps/web` onde ela trabalha.

## Redação

- **Ciclo da checagem**: o módulo de `apps/web` que leva uma checagem de status em status (as ações da redação e o merge). Junta as regras puras (`transition`, reopen só com ocorrência, regras do merge) e as garantias que dependem do banco: conflito pelo hash editorial (409), slug único, `published_at` gravado uma vez, evento na mesma transação. Toda ação que muda texto, inclusive o merge, exige o hash que o editor viu.
- **FactCheckStore**: o *seam* do ciclo da checagem com o banco, uma unidade de trabalho por transação (travar e ler a checagem, contar ocorrências, gravar, registrar evento, mover ocorrências). Dois *adapters*: Postgres e em memória, presos ao mesmo teste de contrato.

## Debate ao vivo

- **rev**: o contador que o gatilho `bump_rev` sobe a cada INSERT ou UPDATE. O feed do site é incremental por rev e não sabe apagar: linha que deixa de valer muda de status, nunca some.
- **Turno**: uma fala de um candidato, de um ou mais segmentos, avaliada pela rubrica da v2 (`turns`). Um turno que deixou de existir vira `obsolete`.
- **Revisão**: o veredito da v2 sobre uma afirmação do debate (`claim_reviews`).
- **Sincronização v2**: o módulo que faz uma passada da v2 sobre um debate: planeja os turnos, avalia e grava, marca os órfãos e revisa as afirmações. Recebe a política (ao vivo ou lote) como dado; o laço de 10 s do ao vivo fica fora dele.
- **TurnSyncStore**: o *seam* de escrita da sincronização v2, para turnos e revisões. Não tem operação de apagar: é assim que a regra do rev vira interface. Dois *adapters*: Postgres e em memória, que também sobe o rev.

## Site

- **Feed**: o que o navegador recebe para montar a página do debate (`/f/<slug>/snapshot.js`, `/f/<slug>/live.js`; o editor usa `/api/debates/<slug>/feed`). O navegador junta as linhas por rev: a de rev maior vence.
- **Poller**: o módulo do navegador dono do tempo de todo polling (intervalo, jitter, backoff, timeout de 8 s, pausa com a aba oculta, descarte de resposta velha). Quem o usa só diz o que buscar e o que fazer com a resposta.
