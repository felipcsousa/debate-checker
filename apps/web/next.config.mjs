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
  reactStrictMode: true,
};

export default nextConfig;
