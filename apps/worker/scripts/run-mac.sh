#!/usr/bin/env bash
# Roda o worker no Mac do usuário no dia do debate:
#   (a) mantém `guara proxy` (túnel para o Postgres da Guará Cloud) religando em loop, em background;
#   (b) espera a porta local responder;
#   (c) roda o worker (`pnpm start`) em loop sob `caffeinate -dimsu`, religando se sair com erro;
#   (d) Ctrl+C encerra tudo (o worker fecha o pipeline com calma; o status do debate não muda).
#
# Configuração por ambiente (todas opcionais):
#   GUARA_PROJECT=debate  GUARA_SERVICE=postgres  GUARA_LOCAL_PORT=5433
#   WAIT_PORT_TIMEOUT_S=120   RESTART_DELAY_S=3
# O DATABASE_URL (no .env da raiz) deve apontar para localhost:$GUARA_LOCAL_PORT.
#
# Uso: apps/worker/scripts/run-mac.sh

set -u
cd "$(dirname "$0")/.." || exit 1 # apps/worker

GUARA_PROJECT="${GUARA_PROJECT:-debate}"
GUARA_SERVICE="${GUARA_SERVICE:-postgres}"
GUARA_LOCAL_PORT="${GUARA_LOCAL_PORT:-5433}"
WAIT_PORT_TIMEOUT_S="${WAIT_PORT_TIMEOUT_S:-120}"
RESTART_DELAY_S="${RESTART_DELAY_S:-3}"

STOPPING=0
PROXY_LOOP_PID=""

say() { printf '%s [run-mac] %s\n' "$(date '+%H:%M:%S')" "$*"; }

kill_tree() { # mata filhos diretos e depois o próprio processo
  local pid="$1"
  [ -n "$pid" ] || return 0
  pkill -TERM -P "$pid" 2>/dev/null || true
  kill -TERM "$pid" 2>/dev/null || true
}

cleanup() {
  STOPPING=1
  say "encerrando..."
  kill_tree "$PROXY_LOOP_PID"
  # garante que nenhum túnel fique para trás
  pkill -TERM -f "guara proxy --project $GUARA_PROJECT --service $GUARA_SERVICE --local-port $GUARA_LOCAL_PORT" 2>/dev/null || true
}
on_signal() {
  say "Ctrl+C recebido"
  cleanup
}
trap on_signal INT TERM
trap cleanup EXIT

port_open() { (exec 3<>"/dev/tcp/127.0.0.1/$GUARA_LOCAL_PORT") 2>/dev/null; }

proxy_loop() {
  while [ "$STOPPING" -eq 0 ]; do
    say "túnel: guara proxy --project $GUARA_PROJECT --service $GUARA_SERVICE --local-port $GUARA_LOCAL_PORT"
    guara proxy --project "$GUARA_PROJECT" --service "$GUARA_SERVICE" --local-port "$GUARA_LOCAL_PORT" -y
    pcode=$?
    [ "$STOPPING" -eq 0 ] || break
    say "túnel caiu (código $pcode); religando em ${RESTART_DELAY_S}s"
    sleep "$RESTART_DELAY_S"
  done
}

command -v guara >/dev/null 2>&1 || { say "ERRO: comando 'guara' não encontrado no PATH"; exit 1; }
command -v pnpm >/dev/null 2>&1 || { say "ERRO: comando 'pnpm' não encontrado no PATH"; exit 1; }

if [ -n "${DATABASE_URL:-}" ] && ! printf '%s' "$DATABASE_URL" | grep -q ":$GUARA_LOCAL_PORT"; then
  say "AVISO: DATABASE_URL do ambiente não usa a porta $GUARA_LOCAL_PORT"
fi

# (a) túnel em background
proxy_loop &
PROXY_LOOP_PID=$!

# (b) espera a porta
say "aguardando a porta $GUARA_LOCAL_PORT (até ${WAIT_PORT_TIMEOUT_S}s)..."
waited=0
until port_open; do
  [ "$STOPPING" -eq 0 ] || exit 0
  if [ "$waited" -ge "$WAIT_PORT_TIMEOUT_S" ]; then
    say "ERRO: a porta $GUARA_LOCAL_PORT não respondeu em ${WAIT_PORT_TIMEOUT_S}s (confira 'guara login' e o projeto/serviço)"
    exit 1
  fi
  sleep 1
  waited=$((waited + 1))
done
say "túnel pronto (porta $GUARA_LOCAL_PORT)"

# (c) worker em loop sob caffeinate (-d tela, -i ocioso, -m disco, -s sistema na tomada, -u usuário ativo)
if command -v caffeinate >/dev/null 2>&1; then KEEP=(caffeinate -dimsu); else KEEP=(); say "AVISO: caffeinate não encontrado; o Mac pode dormir"; fi

while [ "$STOPPING" -eq 0 ]; do
  say "iniciando o worker (pnpm start)"
  ${KEEP[@]+"${KEEP[@]}"} pnpm start
  code=$?
  [ "$STOPPING" -eq 0 ] || break
  if [ "$code" -eq 0 ]; then
    say "worker terminou normalmente (código 0); saindo"
    break
  fi
  say "worker saiu com erro (código $code); reiniciando em ${RESTART_DELAY_S}s"
  sleep "$RESTART_DELAY_S"
  if ! port_open; then say "túnel indisponível; aguardando ele voltar..."; until port_open || [ "$STOPPING" -ne 0 ]; do sleep 1; done; fi
done
exit 0
