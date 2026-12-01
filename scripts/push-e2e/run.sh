# Teste de ponta a ponta das notificações no celular (Web Push) SEM celular: o serviço de push da Mozilla faz o papel
# do aparelho (autopush-client.ts registra um canal com a chave VAPID, recebe o aviso e decifra do lado do aparelho).
# Prova: assinatura VAPID aceita por um serviço real, cifra aes128gcm decifrável, gatilho da fila chamando o push-dispatch.
# A Apple (iPhone) só se testa no aparelho: Configurações → Notificações → Enviar teste.
#
# Rodar NA VPS (precisa do docker do Supabase e do functions.env), com um usuário dono/admin da loja:
#   mkdir -p /tmp/e2e && cp autopush-client.ts /tmp/e2e/   (ou: cat autopush-client.ts | ssh ... "cat > /tmp/e2e/autopush-client.ts")
#   cat run.sh | ssh -i ~/.ssh/spypro_vps root@37.148.134.55 "bash -s -- <user_id> <tenant_id>"
# O aparelho falso e o aviso de teste (prefixo ZZ) são apagados no fim. Resultado esperado: "RESULTADO: OK" e result ok:1.
set -u
USER_ID=${1:?user_id}
TENANT_ID=${2:?tenant_id}
D=/tmp/e2e
rm -f $D/sub.sql $D/out.log
VAPID_PUB=$(grep -m1 '^VAPID_PUBLIC_KEY=' /opt/supabase/functions.env | cut -d= -f2-)
docker run --rm -v $D:/w denoland/deno:1.46.3 deno run --no-lock --allow-net --allow-read=/w --allow-write=/w \
  /w/autopush-client.ts "$VAPID_PUB" "$USER_ID" "$TENANT_ID" > $D/out.log 2>&1 &
PID=$!
for i in $(seq 1 200); do [ -f $D/sub.sql ] && break; sleep 0.2; done
if [ ! -f $D/sub.sql ]; then echo "sem inscricao no autopush"; cat $D/out.log; kill $PID 2>/dev/null; exit 1; fi
# com redirecionamento explícito o -i não engole o resto deste script (que chega pelo stdin do bash -s)
docker exec -i supabase-db psql -U postgres -d postgres -At -v ON_ERROR_STOP=1 < $D/sub.sql
wait $PID
echo "== aparelho de teste (Mozilla) =="
cat $D/out.log
echo "== resultado na fila =="
echo "SELECT id, kind, sent_at IS NOT NULL AS enviado, attempts, to_char(created_at, 'HH24:MI:SS.MS') AS criado, round(extract(epoch FROM sent_at - created_at) * 1000) AS ms_ate_enviar, result FROM public.push_outbox WHERE title LIKE '%ZZ teste de ponta a ponta%';" \
  | docker exec -i supabase-db psql -U postgres -d postgres -At
echo "== limpeza =="
echo "DELETE FROM public.push_subscriptions WHERE user_agent LIKE 'ZZ teste e2e%'; DELETE FROM public.push_outbox WHERE title LIKE '%ZZ teste de ponta a ponta%';" \
  | docker exec -i supabase-db psql -U postgres -d postgres -At
rm -f $D/sub.sql
