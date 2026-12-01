#!/bin/bash
# Instala ou atualiza o ouvinte dos avisos no celular na VPS (container spypro-push-listener).
# Rodar da pasta do repositório, no Git Bash do computador de desenvolvimento:
#   tar -C scripts/push-listener -cf - listener.ts docker-compose.yml install.sh \
#     | ssh -i ~/.ssh/spypro_vps root@37.148.134.55 "mkdir -p /opt/spypro-push-listener && tar -C /opt/spypro-push-listener -xf - && bash /opt/spypro-push-listener/install.sh"
#
# Pré-requisito: migration 20261201000001_push_listener.sql aplicada (cria o papel push_listener, sem login).
# Na 1ª vez gera a senha do papel e liga o login; só o verificador SCRAM vai ao banco (o log_statement=ddl do
# Postgres nunca vê a senha). Nas outras vezes mantém a senha do .env. Sempre copia o CRON_SECRET atual do
# /opt/supabase/functions.env: se ele for trocado, rode este script de novo.
# Nada de segredo é impresso.
set -euo pipefail
D=/opt/spypro-push-listener
FUNCTIONS_ENV=/opt/supabase/functions.env
cd "$D"
umask 077

psql_admin() { docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q -At "$@"; }

if [ "$(echo "SELECT count(*) FROM pg_roles WHERE rolname = 'push_listener';" | psql_admin)" != "1" ]; then
  echo "papel push_listener não existe: aplique antes a migration 20261201000001_push_listener.sql"
  exit 1
fi

DB_LINE=""
[ -f .env ] && DB_LINE=$(grep -m1 '^PUSH_LISTENER_DB_URL=' .env || true)
if [ -z "$DB_LINE" ]; then
  PW=$(openssl rand -hex 32)
  VERIFIER=$(PW="$PW" python3 - <<'PY'
import base64, hashlib, hmac, os
pw = os.environ["PW"].encode()
salt = os.urandom(16)
iterations = 4096
salted = hashlib.pbkdf2_hmac("sha256", pw, salt, iterations)
client_key = hmac.new(salted, b"Client Key", hashlib.sha256).digest()
server_key = hmac.new(salted, b"Server Key", hashlib.sha256).digest()
stored_key = hashlib.sha256(client_key).digest()
b64 = lambda b: base64.b64encode(b).decode()
print(f"SCRAM-SHA-256${iterations}:{b64(salt)}${b64(stored_key)}:{b64(server_key)}")
PY
)
  printf "ALTER ROLE push_listener WITH LOGIN PASSWORD '%s';\n" "$VERIFIER" | psql_admin
  DB_LINE="PUSH_LISTENER_DB_URL=postgres://push_listener:${PW}@supabase-db:5432/postgres"
  unset PW VERIFIER
  echo "senha nova do papel push_listener gravada (login ligado)"
fi

CRON_LINE=$(grep -m1 '^CRON_SECRET=' "$FUNCTIONS_ENV" || true)
if [ -z "$CRON_LINE" ]; then
  echo "CRON_SECRET não encontrado em $FUNCTIONS_ENV"
  exit 1
fi

{
  printf '%s\n' "$DB_LINE"
  printf '%s\n' "$CRON_LINE"
  printf 'PUSH_DISPATCH_URL=http://supabase-gateway:8000/functions/v1/push-dispatch\n'
} > .env.tmp
mv .env.tmp .env
chmod 600 .env
unset DB_LINE CRON_LINE

mkdir -p deno-dir
chown -R 1993:1993 deno-dir
chmod 644 listener.ts docker-compose.yml

docker compose up -d --force-recreate

# espera o "ouvindo" (a 1ª subida baixa o cliente do Postgres para o deno-dir)
for _ in $(seq 1 45); do
  if docker logs spypro-push-listener 2>&1 | grep -q "ouvindo o canal"; then break; fi
  sleep 2
done
docker logs --tail 15 spypro-push-listener 2>&1
docker ps --filter name=spypro-push-listener --format '{{.Names}} {{.Status}}'
