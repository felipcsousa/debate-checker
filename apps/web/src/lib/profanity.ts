// Filtro determinístico do chat: palavrões, ofensas sexuais, slurs, ameaças e links.
// Política: debate político é permitido (ladrão, mentiroso, corrupto, idiota passam);
// só bloqueia palavrão, slur, ameaça e URL. Compara palavras inteiras (nunca trechos de
// palavras) para não pegar "computador", "cuidado", "pintor" etc.

const BLOCKED = { ok: false } as const;
const OK = { ok: true } as const;

// ------------------------------------------------------------------------
// Lista (grafia natural, sem acento). Plural com "s" é gerado automaticamente.
// ------------------------------------------------------------------------

const WORDS = [
  // palavrões
  "porra", "porrada", "merda", "merdinha", "caralho", "buceta", "bucetinha", "punheta", "punheteiro", "xoxota", "carai", "caraio", "caralio", "krl", "crl", "crlh",
  "bosta", "bostinha", "bostao",
  "puta", "putinha", "putaria", "putao", "putona", "puteiro", "putanheiro",
  "putaquepariu", "putaqueopariu", "putasqueospariu",
  "cu", "cuzao", "cuzinho",
  "foda", "fodase", "fodasse", "fodam", "fodamse", "fode", "fodi", "foder", "fodeu",
  "fodido", "fodida", "fodendo", "fodao", "fodona",
  "fuder", "fude", "fudeu", "fudido", "fudida", "fudendo", "fudase",
  "cacete", "xota", "xana",
  "cagar", "cagada", "cagado", "cagao", "cagou", "cagam", "cague", "cagando",
  "escroto", "escrota", "arrombado", "arrombada",
  // ofensas sexuais
  "siririca", "boquete", "xereca", "piroca", "pirocao", "pirocudo", "pirocuda",
  "pauzao", "pauzudo", "tesao", "vagabunda", "vadia", "biscate", "rameira", "quenga",
  // homofóbicos
  "viado", "viada", "viadinho", "viadinha", "viadao", "viadagem", "veado", "veada",
  "bicha", "bichona", "bichinha", "bichice", "sapatao", "sapatona", "boiola", "baitola",
  "paneleiro", "traveco", "traveca",
  // racistas
  "macaco", "macaca", "crioulo", "crioula", "bugre",
  // capacitistas
  "retardado", "retardada", "mongol", "mongoloide", "debiloide", "aleijado", "aleijada",
  // inglês comum
  "fuck", "fucked", "fucker", "fucking", "motherfucker", "fuk", "fck", "shit", "shitty", "bullshit",
  "bitch", "asshole", "dickhead", "pussy", "cunt", "faggot", "fag", "whore", "slut", "bastard",
  // siglas
  "fdp", "pqp", "vsf", "vsfd", "vtnc", "vtmnc", "vtmc", "tnc", "tmnc",
];

// Formas que não seguem o "+s" ou cujo plural/variação é irregular.
const EXTRA_FORMS = [
  "mongois", "sapatoes", "cuzoes", "nigger", "niggers", "nigga", "niggas", "nigguh",
  "motherfuckers", "pussies", "bitches", "dickheads",
];

// Raízes tão distintivas que qualquer palavra começando com elas é bloqueada.
const STEMS = ["caralh", "merd", "punhet", "bucet", "bocet", "xoxot"];

// Formas em que "letras repetidas viram uma" geraria falso positivo (nigger -> "niger", país; fck -> "fc", clube).
const NO_COLLAPSE = new Set(["nigger", "niggers", "dickhead", "dickheads", "fck", "fcks"]);

// Frases já na forma comparada (sem acento, letras repetidas colapsadas: "morra" vira "mora").
const PHRASES: RegExp[] = [
  // ameaças diretas: "vou te matar", "vou matar você", "te mato"
  /\b(?:vou|vamos|irei|iremos|vao) (?:te|lhe|lhes|vos) (?:matar|estuprar|esfaquear|espancar|enforcar|fuzilar|degolar|asasinar|torturar|arebentar|linchar|bater|queimar|furar)\b/,
  /\b(?:vou|vamos|irei|iremos|vao) (?:te|lhe|lhes|vos) dar (?:um |uma )?(?:tiro|facada|soco|sura|porada|pancada|chute)\b/,
  /\b(?:vou|vamos|irei|iremos|vao) (?:matar|estuprar|esfaquear|espancar|enforcar|fuzilar|degolar|asasinar|torturar|linchar) (?:voce|voces|vc|vcs|ele|ela|eles|elas|todos voces|todos vcs)\b/,
  /\bte (?:mato|estupro|esfaqueio|espanco|enforco|fuzilo|degolo|asasino|torturo|lincho)\b/,
  /\b(?:sei|saberei) onde (?:voce|vc|voces|vcs|tu) (?:mora|moram|trabalha|trabalham|estuda|fica)\b/,
  // desejo de morte e incitação
  /\b(?:tomara|espero|quero|queria|desejo) que (?:voce|vc|voces|vcs|tu|ele|ela|eles|elas) (?:mora|moram|seja morto|seja morta|sejam mortos|sejam mortas|va morrer|vao morrer)\b/,
  /\bmora (?:desgracado|desgracada|maldito|maldita|lixo|verme|vagabundo|infeliz|bandido|miseravel)\b/,
  /\b(?:mate|matem|fuzilem|enforquem|asasinem|degolem|linchem|estuprem|espanquem) (?:esse|essa|esses|essas|todos|todas|ele|ela|eles|elas|voce|voces)\b/,
  /\b(?:tem que|temos que|precisa|precisam|deve|devem|devia|deviam|deveriam) (?:matar|fuzilar|enforcar|linchar|degolar|estuprar) (?:todos|todas|ele|ela|eles|elas|voce|voces)\b/,
  /\bvai se (?:matar|suicidar|enforcar)\b(?! de\b)/,
  // ódio
  /\bvolta (?:pra|para) (?:a )?senzala\b/,
  /\bcabeca chata\b/,
  // "tomanocu", "vaitomarnocu" (colado); "no cu" separado já cai na palavra "cu"
  /nocu\b/,
  /\bxing ?ling\b/,
];

// ------------------------------------------------------------------------
// Normalização
// ------------------------------------------------------------------------

const collapse = (s: string) => s.replace(/(.)\1+/g, "$1");
const kToC = (s: string) => s.replace(/k/g, "c");

const RAW = new Set<string>();
const COLLAPSED = new Set<string>();
const WILD_FORMS: string[] = [];
for (const w of [...WORDS.flatMap((w) => [w, `${w}s`]), ...EXTRA_FORMS]) {
  const form = kToC(w);
  RAW.add(form);
  WILD_FORMS.push(form);
  if (!NO_COLLAPSE.has(w)) COLLAPSED.add(collapse(form));
}
const STEMS_C = STEMS.map((s) => collapse(kToC(s)));

function isBanned(word: string): boolean {
  if (word.length < 2) return false;
  if (RAW.has(word)) return true;
  const c = collapse(word);
  return COLLAPSED.has(c) || STEMS_C.some((s) => c.startsWith(s));
}

// "p*rra", "m*rda": o asterisco vale uma letra qualquer; exige 3+ letras reais.
function wildBanned(word: string): boolean {
  const letters = word.replace(/\*/g, "").length;
  if (word.length < 4 || letters < 3 || word.length - letters > 2) return false;
  const re = new RegExp(`^${word.replace(/\*/g, ".")}$`);
  return WILD_FORMS.some((f) => f.length === word.length && re.test(f));
}

// Palavrinhas comuns: uma janela só de palavras assim ("vi a do" -> "viado") nunca conta.
const COMMON_SHORT = new Set([
  "a", "e", "o", "de", "da", "do", "no", "na", "em", "um", "eu", "tu", "vi", "ve", "se", "te", "me", "ja",
  "ao", "os", "as", "ou", "ta", "to", "la", "ai", "so", "mi", "ti", "ca",
]);

// Letras de outros alfabetos que imitam o latino (a, e, o, p, c, x, i...).
const HOMOGLYPHS: Record<string, string> = {
  "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "х": "x", "і": "i", "ѕ": "s", "у": "y", "к": "k", "м": "m", "т": "t",
  "ο": "o", "α": "a", "ε": "e", "ι": "i", "ρ": "p", "ν": "v",
};

const LEET: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s", k: "c" };

/** Minúsculas, sem acento, sem caracteres invisíveis, letras parecidas unificadas. */
function baseText(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[\p{Cf}\u00ad\u180e]/gu, "")
    .replace(/\s+/gu, " ")
    .replace(/\p{Cc}/gu, "")
    .toLowerCase()
    .replace(/[а-яёα-ω]/gu, (ch) => HOMOGLYPHS[ch] ?? ch)
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
}

// ------------------------------------------------------------------------
// Links
// ------------------------------------------------------------------------

const TLDS =
  "com|net|org|br|io|ly|me|gg|tv|xyz|info|biz|app|dev|link|site|online|shop|store|club|top|vip|cc|co|be|ws|gov|edu|ru|cn";
// Domínio só vale se o texto original não tiver maiúscula logo após o ponto ("mentiu.Me explica" é frase, não link).
const DOMAIN_PATTERNS: RegExp[] = [
  new RegExp(`[a-z0-9][a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.(?:${TLDS})(?![a-z0-9])`),
  /(?:^|[^a-z0-9])[a-z]\.(?:me|co|com|ly|be)(?![a-z0-9])/, // t.me, x.com, t.co
];
const LINK_PATTERNS: RegExp[] = [
  /https?:|ftp:|\/\/\w/,
  /\bwww\b/,
  /\(\.\)|\[\.\]|\(dot\)|\[dot\]|\bdot (?:com|net|org)\b/,
  // @usuario (perfil/site); "put@" no meio de palavra não conta
  /(?:^|[\s(])@[a-z0-9_.]{3,}/,
  // telefone/WhatsApp: celular brasileiro formatado (9+ dígitos seguidos: ver hasLongNumber)
  /\(?\d{2}\)?[\s-]?9\d{4}[\s-]?\d{4}/,
];

// 9+ dígitos seguidos é telefone, salvo valores: "R$ 1000000000" ou "1000000000 reais/mil/milhões/bilhões".
function hasLongNumber(base: string): boolean {
  for (const m of base.matchAll(/\d{9,}/g)) {
    const before = base.slice(0, m.index);
    const after = base.slice(m.index + m[0].length);
    if (/r\$\s*$/.test(before) || /^\s*(?:reais|mil|milhoes|milhao|bilhoes|bilhao)(?![a-z])/.test(after)) continue;
    return true;
  }
  return false;
}

function hasLink(base: string, linkBase: string): boolean {
  return LINK_PATTERNS.some((re) => re.test(base)) || DOMAIN_PATTERNS.some((re) => re.test(linkBase)) || hasLongNumber(base);
}

// ------------------------------------------------------------------------
// Verificação
// ------------------------------------------------------------------------

/** Determinístico: ok=false para palavrão/slur/ameaça/link, mesmo disfarçado (acento, leet, repetição, separadores). */
export function checkText(input: string): { ok: true } | { ok: false } {
  const base = baseText(input);
  const linkBase = baseText(input.replace(/\.(?=\p{Lu})/gu, ". "));
  if (hasLink(base, linkBase)) return BLOCKED;

  // Partes alfanuméricas em ordem; null = número puro (quebra sequências de letras soltas).
  const parts: (string | null)[] = [];
  const phraseWords: string[] = [];
  for (const chunk of base.split(" ")) {
    const chunkParts: string[] = [];
    for (const raw of chunk.match(/[a-z0-9@$*]+/g) ?? []) {
      if (/^\d+$/.test(raw)) {
        parts.push(null);
        continue;
      }
      const part = raw.replace(/[013457@$k]/g, (ch) => LEET[ch]);
      parts.push(part);
      chunkParts.push(part);
      phraseWords.push(part.replace(/\*/g, ""));
    }
    // "pu.ta", "p-o-r-r-a": as partes coladas por pontuação formam uma palavra só.
    if (chunkParts.length > 1 && isBanned(chunkParts.join(""))) return BLOCKED;
  }

  for (const part of parts) {
    if (!part) continue;
    if (part.includes("*") ? wildBanned(part) : isBanned(part)) return BLOCKED;
  }

  // Letras/sílabas soltas ("p o r r a", "c u", "pu ta", "f d p"): janelas de partes de até 2 letras.
  for (let i = 0; i < parts.length; i++) {
    let joined = "";
    let unusual = false;
    for (let j = i; j < parts.length && j < i + 10; j++) {
      const part = parts[j];
      if (!part || part.length > 2 || part.includes("*")) break;
      joined += part;
      unusual ||= !COMMON_SHORT.has(part);
      if (j > i && unusual && isBanned(joined)) return BLOCKED;
    }
  }

  const phraseText = collapse(phraseWords.join(" "));
  if (PHRASES.some((re) => re.test(phraseText))) return BLOCKED;
  return OK;
}
