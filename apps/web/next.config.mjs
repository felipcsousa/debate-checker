import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");

// .env da raiz do monorepo (não sobrescreve variáveis já definidas no ambiente).
dotenv.config({ path: path.join(root, ".env"), quiet: true });

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  outputFileTracingRoot: root,
  transpilePackages: ["@debate/shared"],
  serverExternalPackages: ["pg"],
  poweredByHeader: false,
  // Limita o stale-while-revalidate das páginas ISR (padrão: 1 ano): HTML velho apontaria para JS de um build antigo.
  expireTime: 300,
  reactStrictMode: true,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
        ],
      },
      // Payload RSC (navegação/prefetch do Next, header `RSC: 1` + `?_rsc=`) nunca vai para a CDN: a regra
      // de cache de /d/* ignora query string e Vary, e o RSC ficaria guardado no lugar do HTML da página.
      {
        source: "/:path*",
        has: [{ type: "header", key: "rsc" }],
        headers: [
          { key: "CDN-Cache-Control", value: "no-store" },
          { key: "Cloudflare-CDN-Cache-Control", value: "no-store" },
        ],
      },
      // Editor e API do editor: nunca indexar.
      { source: "/editor/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] },
      { source: "/editor", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] },
    ];
  },
};

export default nextConfig;
