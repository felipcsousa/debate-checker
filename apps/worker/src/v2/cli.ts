// Argumentos de scripts/analyze-v2.ts (puro, para testar): rejeita qualquer opção desconhecida antes de tocar no banco.

export interface Args {
  help: boolean;
  slug: string | undefined;
  turns: boolean;
  reviews: boolean;
  dry: boolean;
  force: boolean;
  publish: boolean;
  unpublish: boolean;
  /** Infinity = sem limite */
  limit: number;
}

const BOOL_FLAGS = ["help", "turns", "reviews", "dry", "force", "publish", "unpublish"] as const;
const VALUE_FLAGS = ["slug", "limit"] as const;

/** Lança Error (mensagem em português) para opção desconhecida, valor faltando ou inválido, ou combinação inválida. */
export function parseArgs(argv: readonly string[]): Args {
  const out: Args = { help: argv.length === 0, slug: undefined, turns: false, reviews: false, dry: false, force: false, publish: false, unpublish: false, limit: Infinity };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h") {
      out.help = true;
      continue;
    }
    if (!a.startsWith("--")) throw new Error(`argumento inesperado "${a}"`);
    const eq = a.indexOf("=");
    const name = a.slice(2, eq < 0 ? undefined : eq);
    if ((BOOL_FLAGS as readonly string[]).includes(name)) {
      if (eq >= 0) throw new Error(`a opção --${name} não aceita valor`);
      out[name as (typeof BOOL_FLAGS)[number]] = true;
    } else if ((VALUE_FLAGS as readonly string[]).includes(name)) {
      const value: string | undefined = eq >= 0 ? a.slice(eq + 1) : argv[i + 1];
      if (eq < 0) i++;
      if (!value || (eq < 0 && value.startsWith("--"))) throw new Error(`a opção --${name} precisa de um valor`);
      if (name === "slug") out.slug = value;
      else {
        const n = Number(value);
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < 1) throw new Error("--limit precisa de um inteiro ≥ 1");
        out.limit = n;
      }
    } else {
      throw new Error(`opção desconhecida "--${name}"`);
    }
  }
  if (out.help) return out;
  if (!out.slug) throw new Error("faltou --slug <slug>");
  if (out.publish && out.unpublish) throw new Error("use --publish OU --unpublish, não os dois");
  return out;
}
