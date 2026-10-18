import assert from "node:assert/strict";
import { test } from "node:test";
import { checkText } from "./profanity";

const blocked = (s: string) => assert.equal(checkText(s).ok, false, `deveria bloquear: ${JSON.stringify(s)}`);
const allowed = (s: string) => assert.equal(checkText(s).ok, true, `deveria passar: ${JSON.stringify(s)}`);

test("bloqueia palavrões básicos e ofensas sexuais", () => {
  for (const s of [
    "porra", "que merda", "isso é uma bosta", "vai tomar no cu", "caralho", "filho da puta", "foda-se",
    "vai se foder", "arrombado", "que cagada", "escroto", "buceta", "punheta", "vagabunda", "vadia",
    "seu cuzão", "PORRA!", "Que MERDA é essa", "fdp", "pqp", "vsf", "vtnc", "tnc",
  ]) blocked(s);
});

test("bloqueia slurs racistas, homofóbicos e capacitistas", () => {
  for (const s of [
    "seu macaco", "sua macaca", "crioulo", "volta pra senzala", "cabeça chata",
    "seu viado", "veado", "bicha", "sapatão", "boiola", "paneleiro", "traveco",
    "retardado", "mongoloide", "seu aleijado", "debilóide",
    "nigger", "faggot", "retarded fuck",
  ]) blocked(s);
});

test("bloqueia ameaças e incitação", () => {
  for (const s of [
    "vou te matar", "Vou te matar!", "vou matar você", "vou matar vocês", "eu te mato", "te estupro",
    "vou te esfaquear", "vou te dar um tiro", "sei onde você mora", "tomara que ele morra",
    "espero que você morra", "morra desgraçado", "matem todos eles", "tem que fuzilar todos",
    "vai se matar", "vou te espancar", "se fuder", "vai se fuder", "fudeu tudo",
  ]) blocked(s);
});

test("robusto a acento, caixa, leetspeak e letras repetidas", () => {
  for (const s of [
    "PÓRRA", "pôrra", "p0rr4", "m3rd4", "c4r4lh0", "f0d4-s3", "put@", "b0st4", "v14d0", "v0u t3 m4t4r",
    "porraaaa", "meeerda", "putaaaa que pariu", "carrralho", "fooodaaa", "viaaado",
  ]) blocked(s);
});

test("robusto a letras separadas por pontos, espaços, hífens e curingas", () => {
  for (const s of [
    "p.o.r.r.a", "p o r r a", "p-o-r-r-a", "p_o_r_r_a", "m e r d a", "c a r a l h o", "f.d.p", "f d p", "c u", "c.u",
    "pu.ta", "pu ta", "fo da", "pu-ta", "m*rda", "p*rra", "f*da-se", "c*ralho", "pu*a", "b*sta",
    "p\u200bo\u200br\u200br\u200ba", // zero-width entre as letras
    "ｐｏｒｒａ", // largura total
    "рorra", // "р" cirílico
  ]) blocked(s);
});

test("bloqueia palavrão no meio de uma frase normal", () => {
  blocked("eu acho que o candidato é uma merda e não sabe nada");
  blocked("Isso foi mentira, que porra é essa?");
  blocked("o moderador é um fdp");
  blocked("ninguém aguenta mais esse caralho de propaganda");
});

test("bloqueia links, domínios, @perfis e telefones", () => {
  for (const s of [
    "https://exemplo.com", "http://x.y/abc", "www.golpe.com", "acesse exemplo.com.br", "bit.ly/abc123", "t.me/grupo", "wa.me/5511999999999",
    "youtu.be/abc", "meusite.xyz", "exemplo[.]com", "exemplo (dot) com", "me segue @fulano_oficial", "(11) 91234-5678",
    "11912345678", "chama no 5511912345678", "contato fulano@gmail.com", "WWW.SITE.COM",
  ]) blocked(s);
});

test("política forte e críticas sem palavrão passam (é debate)", () => {
  for (const s of [
    "ladrão", "o candidato é um ladrão", "mentiroso!", "corrupto", "você é um mentiroso e corrupto", "bandido", "canalha",
    "vergonha nacional", "idiota", "imbecil", "burro", "ele não tem vergonha na cara", "desgraçado", "lixo de político",
    "vagabundo", "petralha", "coxinha", "bolsominion", "mortadela", "esse governo é um desastre", "pena de morte já",
    "bandido bom é bandido morto", "estupro é crime hediondo", "o Lula mente", "Bolsonaro mente", "Pinto", "o deputado Pinto",
    "Pintor", "Lula 13", "Bolsonaro 22", "voto 13 e você?", "lei 14.133/2021", "PL 2630/2020", "R$ 1.000.000.000 de reais",
    "de 2018 a 2022 e 2026", "17h30", "08:00", "10 mil pessoas",
  ]) allowed(s);
});

test("falsos positivos protegidos: palavras que contêm trechos de palavrões", () => {
  for (const s of [
    // "cu"
    "computador", "cuidado", "curto", "curso", "cultura", "culpa", "cúmplice", "acusar", "escuta", "escultura", "cubo", "cuba", "cuiabá",
    "circunstância", "secular", "ocular", "particular", "calcular", "oculto", "acumula", "ocupa",
    // "puta"
    "disputa", "disputado", "reputação", "computa", "computação", "deputado", "deputada", "imputa", "reputado", "putativo", "putrefato",
    // "pinto/pau/pica"
    "pintor", "pintura", "pintar", "pica-pau", "pau-brasil", "pauta", "paulista", "pausa",
    // "merda/mercado"
    "mercado", "merenda", "mercenário", "mercúrio", "meridiano",
    // "caralho/cara"
    "cara", "caramba", "carambola", "caravana", "paralelo", "carlos",
    // "porra/porta/porão"
    "porta", "porão", "portão", "porto", "poro", "porque", "porém", "porquê", "por ora",
    // "foda/fome"
    "foco", "fome", "fonte", "fogo", "fada", "fosso",
    // "bosta/boston"
    "bostoniano", "basta", "bota", "bolsa", "bosque",
    // "viado/via"
    "viaduto", "viadutos", "via", "viagem", "viajar", "avião", "vida", "viável",
    // "macaco/maca"
    "macarrão", "maca", "macacão", "macaúba", "macapá",
    // "bicha/bicho"
    "bicho", "bichos", "bichinho", // "aleijado/aleijadinho", "mongol/mongólia", "niger/níger"
    "Aleijadinho", "Mongólia", "Níger", "Nigéria", "negro", "preto", "branco", "pardo",
    // identidade sem ofensa
    "gay", "lésbica", "homossexual", "transgênero", "bissexual", "deficiente", "autista", "cego", "surdo", "indígena", "judeu",
    // frases do cotidiano e do debate
    "a cor no mapa", "a cor na parede", "vi a do João", "eu vi o do ex-presidente", "ele vai se matar de trabalhar", "a via do Congresso", "o viaduto do Chá", "vou à pauta", "bom dia a todos", "boa noite",
    "isso é um absurdo", "concordo com você", "o que o candidato disse sobre saúde?", "proposta de educação é boa",
    "vamos matar a charada", "vou matar a fome", "matar aula", "matar o tempo", "vou te ligar amanhã", "te amo", "te ajudo",
    "espero que ele não morra", "tomara que ele vença", "sei onde fica a escola", "FC Barcelona", "Flamengo FC", "c) o segundo ponto", "item d) e e) estão errados", "R.I.P.", "S.A.", "etc. e tal", "ex.: isso", "p.ex. saúde",
    "Acabou. Com certeza foi isso", "isso mesmo.Brasil", "obrigado.Agora", "fim.Contra", "Dr. Silva", "Sr. Pinto",
  ]) allowed(s);
});

test("nick e frases com pontuação normal passam", () => {
  for (const s of ["Maria_Silva", "joao.pedro", "Ana-Lu", "Zé da Silva", "Beto 2026", "torcedor13", "Apoiador do Pinto"]) allowed(s);
});

test("é determinístico (mesma entrada, mesmo resultado)", () => {
  for (const s of ["porra", "bom dia", "p.o.r.r.a", "exemplo.com"]) {
    assert.deepEqual(checkText(s), checkText(s));
  }
});

test("domínio não casa com maiúscula logo após o ponto (frase colada)", () => {
  for (const s of ["ele mentiu.Me explica", "errado.Com isso", "foi isso.Net também", "acabou.Org"]) allowed(s);
  for (const s of ["site.com", "olha site.com.br", "meusite.xyz"]) blocked(s);
});

test("dick sai da lista; cacete, xota, xana e 'no cu' colado entram", () => {
  allowed("Dick Cheney");
  for (const s of ["cacete", "que cacete", "xota", "xana", "tomanocu", "vaitomarnocu", "toma no cu", "vai tomar no cu", "TOMANOCU"]) blocked(s);
  for (const s of ["no cume", "no curso", "no culto", "no cubo", "nocurso"]) allowed(s);
});

test("9+ dígitos: bloqueia telefone, permite valores em dinheiro", () => {
  for (const s of ["chama 123456789", "11912345678", "5511912345678"]) blocked(s);
  for (const s of ["R$ 1000000000", "R$1000000000", "1000000000 reais", "1000000000 mil", "2000000000 milhões", "3000000000 bilhões"]) allowed(s);
});
