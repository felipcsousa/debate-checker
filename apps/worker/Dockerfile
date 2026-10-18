# Build a partir da RAIZ do monorepo:  docker build -f apps/worker/Dockerfile -t debate-worker .
# (não testado nesta máquina)
FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl unzip python3 \
 && rm -rf /var/lib/apt/lists/*

# yt-dlp (binário standalone) + deno (runtime JS que o yt-dlp usa para o YouTube)
RUN curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux -o /usr/local/bin/yt-dlp \
 && chmod +x /usr/local/bin/yt-dlp \
 && curl -fsSL https://github.com/denoland/deno/releases/latest/download/deno-x86_64-unknown-linux-gnu.zip -o /tmp/deno.zip \
 && unzip -o /tmp/deno.zip -d /usr/local/bin && rm /tmp/deno.zip

RUN corepack enable
WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml* ./
COPY packages ./packages
COPY apps/worker ./apps/worker
RUN pnpm install --filter worker... --frozen-lockfile=false

ENV NODE_ENV=production
# Aplica o schema (idempotente) e inicia o loop do worker.
COPY db ./db
CMD ["sh", "-c", "(command -v psql >/dev/null && psql \"$DATABASE_URL\" -v ON_ERROR_STOP=1 -f db/schema.sql || true); exec pnpm --filter worker start"]
