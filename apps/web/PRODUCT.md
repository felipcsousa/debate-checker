# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
Eleitores brasileiros. Usam o site como fonte primária para acompanhar um debate eleitoral (assistindo pelo player do próprio site) ou como segunda tela enquanto assistem na TV. Usam tanto no celular quanto no desktop. Voltam depois do debate para ver o resultado, as checagens e compartilhar.

## Product Purpose
Acompanhar debates eleitorais com a transcrição de cada fala, a checagem das afirmações com fontes e um placar da qualidade das respostas, atualizado enquanto os candidatos falam. Fora dos debates, publica checagens de afirmações dos candidatos nas redes, conduzidas pela redação.

## Positioning
Junta, ao vivo e na mesma tela, o vídeo, a transcrição, a checagem com fonte e uma nota por resposta com método público. A leitura automática (IA) é revisada por pessoas nas checagens das redes; no debate, tudo é gerado automaticamente e o site diz isso.

## Operating Context
- Debate ao vivo: picos curtos de audiência, muita gente no celular, uso de segunda tela.
- Depois do debate: leitura do resumo, das checagens e compartilhamento (cartões e imagens de OG).
- Redação: equipe editorial publica checagens de redes pelo backoffice (fora do escopo público).

## Capabilities and Constraints
- Next.js (app router) em `apps/web`, CSS próprio em `src/styles/public`, sem framework de UI.
- Método de análise atual: v2 (nota por turno de resposta, rubrica de evasão, propostas, revisão das checagens). A v1 vale só como histórico dos debates em que rodou.
- Feed incremental por rev; páginas com ISR e CDN.
- Termos fixos: turno, revisão, checagem, veredito (verdadeiro, impreciso, enganoso, falso, sem dados).

## Brand Commitments
- Nome "Checagem ao vivo" e domínio debates.cc por enquanto; no futuro a marca vai evoluir para checagens.cc.
- Não pode parecer partidário: cores dos candidatos só identificam os candidatos; o resto é neutro.

## Evidence on Hand
- Debates reais (Band, 2º turno, 18/10/2026) com checagens, turnos e placar.
- Fotos dos candidatos com crédito.
- Não há depoimentos, números de audiência públicos nem parceiros a citar.

## Product Principles
- Imparcialidade visível: mesmo tratamento para todos os candidatos, método público.
- Fonte sempre à mão: todo veredito leva às fontes.
- Transparência sobre a IA: dizer o que é automático e o que passou por pessoas.
- Ao vivo primeiro: o que está acontecendo agora é o que aparece primeiro.

## Accessibility & Inclusion
Público amplo (eleitores de todas as idades): texto legível no celular, contraste alto, veredito nunca só por cor (rótulo e glifo), respeito a `prefers-reduced-motion`.
