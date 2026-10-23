# Glossário do domínio

Termos que o código e as conversas de design usam com sentido fixo. O desenho completo da checagem de redes está em `docs/redes.md`.

## Redes sociais

- **Post**: uma publicação de um candidato numa rede, coletada automaticamente ou enviada pela redação. Linha de `social_posts`.
- **Passo**: o trabalho que um post faz numa chamada, escolhido pelo `status` dele: preparação (`new`), mídia (`fetching` e `transcribing`, que são um passo só) e extração (`extracting`).
- **Fila de posts**: o módulo que leva os posts de passo em passo até `done`, `error` ou `ignored`. É dono das tentativas e da espera por transmissões ao vivo. Recebe um *PostStore* e a *memória de checagens* como dependências.
- **PostStore**: o *seam* entre a fila de posts e o banco. Lista os posts com trabalho a fazer e grava mudanças só se o status ainda é o esperado (compare-and-set). Tem dois *adapters*: Postgres (produção) e em memória (testes), presos ao mesmo teste de contrato.
- **Afirmação**: um trecho checável extraído de um post (`ExtractedClaim`).
- **Memória de checagens**: o módulo que decide se uma afirmação é nova ou repete uma checagem (ou uma afirmação de debate) e grava o resultado: cria a checagem em triagem ou anexa uma ocorrência, reabrindo a descartada e atualizando a prioridade na mesma transação. A interface é `place(post, afirmação)`, que devolve `created`, `matched` ou `skip`. É dona do lock que impede dois posts de criarem a mesma checagem.
- **Checagem**: uma linha de `fact_checks`, o item editorial que a redação conduz de triagem a publicada.
- **Ocorrência**: uma vez em que uma checagem apareceu, num post ou num debate (`claim_occurrences`).
- **Alcance**: o tamanho do público de um post (visualizações; sem elas, os seguidores da conta). A prioridade usa o maior alcance entre as ocorrências.
- **Redação**: a equipe editorial e o backoffice em `apps/web` onde ela trabalha.
