# CRM Spy Pro

CRM/ERP multi-tenant em produção (https://spypro.com.br) com integrações de e-commerce, mensageria e marketing. Originado no Lovable Cloud, migrado em 2026-05-08 para um Supabase próprio no cloud e, em **2026-10-03, para um Supabase auto-hospedado numa VPS própria** (Fase M). O projeto cloud (`fsrgtnasverkkqkbnmzf`) segue ligado só até ser pausado após a validação. Frontend self-hosted via EasyPanel **na mesma VPS do backend desde 26/11/2026** (antes ficava em outro servidor, 201.76.43.130, mantido só como cópia até ser desligado).

> **Secrets** (DB password, service_role JWT, CRON_SECRET, edge function secret values, PATs) **não estão neste arquivo**. Estão na auto memory local em `~/.claude/projects/.../memory/reference_secrets.md` (gitignored). Se precisar deles e não tiver acesso à memory: pegar com o owner do projeto.

## Stack

- **Frontend**: Vite 5 + React 18 + TypeScript + shadcn/ui (Radix) + Tailwind + React Router 7 + TanStack Query 5. Build: `vite build`. Dev: `npm run dev`.
- **Backend**: Supabase auto-hospedado (Postgres 17 + Auth + REST + Realtime + Storage + Edge Functions Deno). 105 edge functions, 170 tabelas com RLS, 404 policies, 40 cron jobs.
- **Deploy**: frontend via EasyPanel (Dockerfile + nginx, Build Args `VITE_SUPABASE_URL` e `VITE_SUPABASE_PUBLISHABLE_KEY`). **O deploy é feito pelo Claude (desde 12/11/2026):** frontend = `curl` no gatilho de implantação do EasyPanel depois do push no `main` (URL em `reference_secrets.md` na auto memory, NUNCA neste arquivo); resposta "Deploying...". **Conferir que pegou:** o hash de `/assets/index-*.js` no `index.html` do site fica igual ao do `dist/index.html` local; se não mudar em ~5 min, disparar de novo (01/12/2026: um gatilho logo depois de outro deploy reiniciou o app com a imagem anterior). Edge functions: `powershell scripts/deploy-functions-vps.ps1 [-Only <nome>]` (copia para a VPS e reinicia o runtime; `supabase functions deploy` NÃO se aplica ao servidor novo).
- **Owner / login dev**: `usechronic@gmail.com` (cadastros bloqueados por trigger + `DISABLE_SIGNUP`). Segunda conta (16/11/2026): `outback@spypro.com.br`, tenant próprio "Outback". Criar conta: desligar `block_new_signups` com `psql -U supabase_admin` (postgres não é dono de auth.users), POST `/auth/v1/admin/users` com `user_metadata.company_name` (o gatilho `handle_new_user` cria profile + tenant + admin) e religar.

## Supabase ativo (auto-hospedado na VPS)

| Campo | Valor |
|---|---|
| API / Auth / Storage / Functions | `https://api.spypro.com.br` |
| Studio (basic auth) | `https://studio.spypro.com.br` |
| Servidor | VPS `37.148.134.55` (Ubuntu, 4 vCPU / 8 GB), SSH como root com a chave `~/.ssh/spypro_vps` |
| Stack | `/opt/supabase` (docker compose oficial + `docker-compose.spypro.yml`); `sh run.sh status|logs|restart` |
| Segredos do stack | `/opt/supabase/.env` (cópia local em `Documents/segredos/vps-supabase.env`) |
| Secrets das edge functions | `/opt/supabase/functions.env` (`docker compose up -d functions` após editar) |
| Banco | só por túnel SSH: `ssh -L 6543:127.0.0.1:6543 root@37.148.134.55`, usuário `postgres`, senha em `.env` (`POSTGRES_PASSWORD`) |
| Backup | diário 03:30 em `/opt/backups` (3 versões) + cópia criptografada no Google Drive (rclone) |
| EasyPanel (fronts) | `https://easypanel.spypro.com.br` (ou `:3000`); apps `spypro/crm-spy-pro` (spypro.com.br, www, grupovip/cadastro.lojaoutback.com.br) e `outback/formulario-recomeco` (lojaoutback.com.br, www). O Traefik do EasyPanel atende 80/443 de tudo (api, studio, evolution, r.usechronic). Domínio novo que não ganhou certificado: `docker service update --force easypanel-traefik` |

> Detalhes operacionais, pendências e armadilhas da migração: memory `project_vps_migration.md`. Projetos antigos: Lovable `vmqyklqchwtwbrpowdgk` (desativado) e Supabase cloud `fsrgtnasverkkqkbnmzf` (a pausar).

### JWTs

- **Anon** (publicável, já vai pro bundle do cliente): `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIiwiaWF0IjoxNzkxMDU1ODc3LCJleHAiOjE5NDg3MzU4Nzd9.ki0jQ7AACUbRaqhgwSTC-EHOq1S0CsaEBdGnVIyWi3g`
- **Service Role**: _ver `/opt/supabase/.env` ou memory_

### Auth dos JWTs (importante)

O stack usa **chaves assimétricas ES256** (mais as legadas HS256). Por compatibilidade com o desenho original, todos os edge functions seguem com `verify_jwt = false` em `supabase/config.toml` e o runtime com `FUNCTIONS_VERIFY_JWT=false`. **Auth é feita em código** via `_shared/auth-guard.ts`:

- `requireUserAuth(req)` — exige JWT do usuário (resolve tenant via `get_user_tenant_id`).
- `requireInternalAuth(req)` — aceita `SUPABASE_SERVICE_ROLE_KEY` (Bearer) ou `CRON_SECRET` (Bearer ou header `x-cron-secret`).
- `requireUserOrInternalAuth(req)` — aceita ambos (usado em funções com modo "usuário" e modo "cron/watchdog").

**CORS:** o gateway Envoy foi restrito a `spypro.com.br`, `studio` e `api` (o padrão do compose oficial refletia qualquer origem). Reaplicar em `volumes/api/envoy/lds.template.yaml` se rodar `update.sh`.

**URL das funções em SQL:** nunca escrever o domínio em cron/função; usar `public.functions_base_url() || '/functions/v1/<fn>'` (setting `app.settings.functions_url` ou padrão do servidor). Desde 20/11/2026 o setting é `http://supabase-gateway:8000` (rede interna do Docker; acabou com os timeouts de DNS dos crons). Aplicado com `psql -U supabase_admin` (`ALTER DATABASE postgres SET ...`; o usuário postgres não tem permissão); desfazer com `ALTER DATABASE postgres RESET app.settings.functions_url`.

**Falha segura (05/10/2026):** as comparações de segredo do guard são em tempo constante e um segredo ausente ou vazio nunca autoriza (antes, sem `SUPABASE_SERVICE_ROLE_KEY` no ambiente, uma requisição sem cabeçalho passava como interna: `undefined === undefined`). Testes unitários em `supabase/functions/tests/auth-guard-unit.test.ts` (12 casos).

Catch handler de função deve repassar `Response` thrown pelo guard:
```ts
} catch (err) {
  if (err instanceof Response) return err;
  // ...
}
```

## Vault & Edge Function Secrets

Vault (`vault.secrets`):
- `CRON_SECRET` — usado em headers de cron internos. Acesso recomendado:
  ```sql
  (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET' LIMIT 1)
  ```
  Para crons, usar a função utilitária `public.get_internal_headers()` que monta `{Content-Type, x-cron-secret}` direto.
- `TENANT_DATA_ENCRYPTION_KEY` — gerada em 2026-05-08, usada pelos triggers `trg_encrypt_bling_tokens`, `trg_encrypt_melhor_envio_tokens`, `trg_encrypt_email_smtp_password`. A chave foi **copiada do cloud para o servidor novo**, então tokens cifrados continuam decifráveis (o reset de 2026-10-03 zerou as integrações; a Loja Integrada já foi reconectada com Personal Token).

Edge Function Secrets (hoje em `/opt/supabase/functions.env` no servidor; valores também em memory):
```
ALLOW_PREVIEW_ORIGINS, BLING_CLIENT_ID/SECRET, CHATWOOT_*, CRON_SECRET,
EVOLUTION_API_KEY/URL, FRONTEND_URL, INSTAGRAM_APP_ID/SECRET,
LI_WEBHOOK_SECRET, LOJA_INTEGRADA_API_KEY/APP_KEY,
MELHOR_ENVIO_CLIENT_ID/SECRET/ENVIRONMENT/WEBHOOK_SECRET,
META_APP_ID/SECRET/WEBHOOK_VERIFY_TOKEN, N8N_WEBHOOK_URL
```
`SUPABASE_URL` (aqui = URL pública `https://api.spypro.com.br`, porque as funções montam URLs de webhook/OAuth/e-mail a partir dela), `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`, `SUPABASE_DB_URL` são injetados pelo runtime.

## Estrutura

```
src/
  pages/                 # 25 rotas top-level (Sales, Products, Clients, Envios, Integrations, ...)
  components/            # por domínio: sales, products, clients, envios, integrations, atendimentos,
                         # automations, email-marketing, instagram, ui (shadcn), common, layout, ...
  components/common/SyncProgressBanner.tsx  # banner reutilizável de progresso de sync (LI + ME)
  hooks/                 # useSyncStatus, useMelhorEnvio, useBlingSync, useDashboardStats, useAtendimentos, ...
  integrations/supabase/ # client.ts (auto-gerado) + types.ts (tipos do DB, regenerar via gen types)
  contexts/              # AuthContext, etc.
supabase/
  functions/             # 105 edge functions Deno
    _shared/             # auth-guard.ts, li-sync-*.ts, melhor-envio-*.ts, ai-chat-*.ts, ...
    li-sync/             # sync de Loja Integrada (waitUntil + time budget 110s)
    li-job-processor/    # incremental sync recorrente (waitUntil)
    li-reconciliation-processor/  # reconciliação manual ou periódica
    melhor-envio/        # OAuth + sync + webhooks ME
    bling-*/             # OAuth + sync + jobs Bling
    instagram-*/         # ~25 funções Instagram
    whatsapp-webhook/    # webhook Evolution API
    ai-chat/             # bot principal (5.5x do limite — em decomposição)
    delete-account/      # exclusão de conta (cascade via DB direto)
  migrations/            # SQL versionado
  config.toml            # cada função tem `verify_jwt = false`
docs/, sql/, scripts/    # docs internos, snippets SQL ad-hoc, scripts utilitários
```

`src/integrations/supabase/types.ts` é **autogerado** — não editar manualmente. Regenerar SEM CLI/docker local, pelo postgres-meta do servidor: `ssh ... "curl -s 'http://<ip do container supabase-meta>:8080/generators/typescript?included_schemas=public&detect_one_to_one_relationships=true'" > types.ts` (IP: `docker inspect supabase-meta`; salvar UTF-8 sem BOM e LF) e o snapshot com `docker exec supabase-db pg_dump -U postgres -d postgres -s -n public --no-owner --no-privileges --no-comments > sql/FULL_MIGRATION.sql`; conferir com `deno run --allow-read scripts/check-schema-drift.ts` (rodar na VPS com `docker run denoland/deno`). Última regeneração: 05/10/2026 (drift 0). Alternativa com túnel SSH aberto: `supabase gen types typescript --db-url postgresql://postgres:<senha>@127.0.0.1:6543/postgres --schema public` (UTF-8/LF; ver `sql/SOURCE_OF_TRUTH.md`).

## Tenants e dados

- Tenants: **Use Chronic** (principal; o banco foi zerado em 2026-10-03) e **Outback** (criado em 16/11/2026, vazio, sem integrações).
- Loja Integrada reconectada com Personal Token (expira em 03/01/2027); dados reimportados (≈15,8 mil clientes, 7,3 mil produtos, 9,8 mil pedidos).
- Melhor Envio, Instagram (3 canais), WhatsApp (instâncias Evolution), SMTP e credenciais de IA: **a reconectar** (Fase 5 do plano).
- Antes do reset (histórico): WhatsApp `useokok`/`outback` ok, `hazetabacria` a reconectar.

## Sync de Loja Integrada

Edge function `supabase/functions/li-sync/index.ts`. Body:
```json
{ "integrationId": "...", "syncType": "customers|products|orders|all", "action": "register-webhook" }
```

- Background via `EdgeRuntime.waitUntil(runFullSync(...))`, time budget ~110s por chamada.
- Loop interno até `last_offset = 0` ou deadline.
- Quando todos os entityTypes terminam (`last_offset = 0`), `runFullSync` chama `registerWebhooks()` registrando em `https://api.awsli.com.br/webhooks/v1/{cliente,produto,pedido}` apontando para `${SUPABASE_URL}/functions/v1/li-webhook`. Token salvo em `integrations.metadata.webhook_token`.

### Rodada automática (`li-job-processor`, cron 5 min) em fila (04/12/2026)

O cron só monta a fila (`li-job-processor/chain.ts`): cada etapa (`orders` → `customers` → `products` → `coupons`, de todas as lojas nessa ordem) roda numa **chamada própria**, que chama a função de novo com o resto da fila ao terminar; etapa não começa depois de 4 min (a próxima rodada pega). Cada etapa grava seu `last_sync_<etapa>_at` ao terminar; a regra do intervalo tem 4 min de folga (sem ela, 5 min virava 10). **Por quê:** o runtime dá ~3 s de CPU por processo; chamadas seguidas da mesma função reaproveitam o processo até ~1 s de CPU, e chamadas **simultâneas** dividem o mesmo limite (medido no edge-runtime v1.76.2). A rodada inteira numa chamada morria na Use Chronic desde 01/12. Medido depois: rodada completa em 1:50–2:50, sem corte. Armadilhas achadas: consulta que baixa "todos os ids" para comparar volta no máximo **1.000 linhas** (PostgREST `PGRST_DB_MAX_ROWS`): conferir com `count` + `.in()` por página; `/v1/cliente` não tem ordem nem filtro (`since_id` é ignorado); `/v1/produto` vem do mais novo para o mais velho (produto novo = 1ª página). A tabela `li_sync_jobs` (retomada de jobs) não existe: `resumeStuckJobs` falha calado.

### Tabela `li_sync_state` — colunas REAIS

```
id, integration_id, tenant_id, entity_type ('customers'|'products'|'orders'),
last_synced_at, last_offset, last_cursor, records_synced, total_count, updated_at
```

⚠️ **Não inclua** `current_page`, `total_pages`, `sync_status`, `extra` em SELECTs — colunas não existem; o query inteiro falha em silêncio. Bug "stuck at 100" de 2026-05-09.

RLS de `li_sync_state` usa `tenant_id = public.get_user_tenant_id(auth.uid())` (igual a `li_orders`/`li_customers`). **Não usar** subquery em `team_members` — quebra para tenant owners que não estão lá.

### Watchdogs cron

| Job | id | Schedule | Threshold | O que faz |
|---|---|---|---|---|
| `li-sync-watchdog` | 21 | `* * * * *` | 90s sem update | Detecta `li_sync_state.last_offset > 0 AND updated_at < NOW() - 90s` e dispara `li-sync` via `pg_net.http_post` com `CRON_SECRET`. |
| `me-sync-watchdog` | 22 | `* * * * *` | 60s | Mesmo conceito para `me_sync_jobs`. ME function termina por design em ~50s. |

Migrações: `20260509000001_li_sync_watchdog.sql`, `20260509000002_me_sync_watchdog.sql`.

### `SyncProgressBanner`

`src/components/common/SyncProgressBanner.tsx` — polling 5s. Mostra progresso enquanto sincronizando (`offset > 0 && updated_at < 5min`) E também mostra contagem final após concluir (✓ X / Y sincronizados, com checkmark verde). Usado em `SalesContent`, `ProductsContent`, `ClientsContent`, `EnviosContent`. Para LI lê `li_sync_state.last_offset / total_count`. Para ME lê `me_sync_jobs.items_saved / items_total`.

## Cron jobs e auth

32 jobs ativos. Padrão correto: `headers := public.get_internal_headers()` no `net.http_post`. Para crons que demoram >5s, adicionar `timeout_milliseconds := 90000`.

Funções cron-driven que requerem `requireInternalAuth` aceitam o header `x-cron-secret` que `get_internal_headers()` envia.

Para listar/diagnosticar jobs e respostas HTTP: ver `reference_operations.md` na auto memory local.

## Realtime

Tabelas no `supabase_realtime` publication (tem que estar lá pra `postgres_changes` chegar no cliente): `conversations`, `messages`, `li_orders`, `bling_orders`, `me_shipments`, `integrations`, `li_customers`, `li_products`, `bling_customers`, `bling_products`, `me_sync_jobs`, `bling_sync_jobs`, `tenant_tokens`, `token_transactions`, `customer_rfm_snapshots`, `generated_coupons`. Migration `20260509000005`.

`REPLICA IDENTITY FULL` em todas — necessário pra UPDATE/DELETE com filter por coluna funcionarem.

Para subscriptions com múltiplos consumidores, **não** usar `Date.now()` em channel name (race condition entre instâncias). Padrão: extrair sub para hook próprio chamado uma única vez no topo da árvore. Frontend uses prefix-match invalidation do React Query pra propagar.

**Evento pode se perder (02/12/2026):** o servidor desliga o Realtime quando ninguém está conectado ("Tenant has no connected users") e, ao religar (alguém abriu o CRM ou tocou numa notificação), leva ~1 min recriando o slot de replicação; nesse intervalo o canal diz `SUBSCRIBED` mas os eventos somem (20 religadas em 48 h). Tela que depende de evento: recarregar depois da própria ação (ex.: `useSendMessage` → `onSettled`) e ter busca periódica de segurança (chat aberto: 30 s). Reaproveitar o mesmo nome de canal ao refazer a inscrição NÃO é problema na realtime-js 2.105 (o `leave()` fecha o canal na hora; testado).

## API da Loja Integrada (v2) e área de Marketing

Especificação oficial (OpenAPI, 740 KB): https://api-docs.lojaintegrada.com.br/openapi/API-Loja-Integrada.json (a página é Scalar, renderizada por JS; a spec está em `/openapi/API-Loja-Integrada.json`). Base `https://api.awsli.com.br`: `/v1/...` (loja) e `/v3/marketing/...`. Auth: `Authorization: Basic <Personal Token>` (`_shared/li-auth.ts`). **Limite: 100 chamadas/min por loja** (429 acima); `_shared/li-marketing.ts` repete com espera.

- **Webhook da loja FUNCIONA (conferido 15/12/2026)**: registrado em 09/10 e 16/11, o `li-webhook` recebe pedido/produto em ~3 s (467 eventos em 24 h) e também chama `processOrderNotificationsInJob`. O `PUT /webhooks/v1/{pedido,produto}` com Personal Token pode devolver 401 "Acesso negado" num registro NOVO (motivo em `integrations.metadata.webhooks_error`); o `li-job-processor` (5 min) continua como rede de segurança.
- **Marketing (`/v3/marketing`)**: automações nativas da loja ids 6 carrinho (`AbandonedCartAutomation`), 7 navegação (`AbandonedBrowsingAutomation`), 2 pedido (`AbandonedOrderAutomation`), regras de tempo em minutos (60/1440/2880); `GET campaign/{id}` lista os abandonos (`recipient` pode vir nulo e o e-mail só em `recipientIdentifier`; status `F` = encerrada, e o carrinho de `campaign/details/{id}` vem **vazio** depois disso: capturar enquanto pendente); `POST rules/toggle` (`abandoned-cart`, `abandoned-product`, `cancelled-order`; o mapeamento chave→automação é palpite e o `li-marketing` confere e reverte); `POST automations/optout`; newsletter v3 trava em 1.000 (usar a v1: 100 por página, ordenada por e-mail, não ordena por id; limite acima de 100 devolve vazio); lista de espera responde em snake_case (`total_records`, `results`, `produto_id`) ao contrário da doc, e só dá a contagem por produto.
- **Código**: `_shared/li-marketing.ts` (cliente), `_shared/abandonment-render.ts` (carrinho em HTML/texto, janela de silêncio, `nextDueStep`), `_shared/email-coupons.ts` (cupom único), `abandonment-capture` (cron 10 min), `abandonment-processor` (cron 1 min; e-mail e WhatsApp; só atende abandonos depois de `abandonment_flows.enabled_at`; reserva o envio em `abandonment_flow_sends` antes de enviar: no máximo uma vez), `li-marketing` (status/toggle da nativa), `li-marketing-jobs` (newsletter 15 min, outbox 5 min, waitlist diário, groups 1 min), `li-customer-groups` (grupos de clientes com prévia/desfazer). Front: página "Recuperação LI" no menu Automação (`/recuperacao-li`, `pages/RecuperacaoLI.tsx`; componentes em `components/email-marketing/recovery/`).
- **Fluxos** (`abandonment_flows`, um por tipo: cart, browse, order, welcome): cada etapa de e-mail é uma campanha `email_campaigns` com `flow_kind/flow_step` (editor, rastreio e métricas reaproveitados; escondidas da lista normal e do contador). Variáveis: `cart_items` (bloco "Itens do carrinho"), `cart_items_text`, `cart_total`, `cart_count`, `cart_url` (`/carrinho/index` da loja), `product_name/url/image`, `store_url`, mais as de cupom. Precisa de `integrations.metadata.store_url` (endereço da loja). O rodapé dos modelos usa `integrations.metadata.footer_address` (campo em Recuperação LI → Loja Integrada, `useFooterAddress`); sem ele sai o texto de exemplo "Endereço da empresa". Boas-vindas = novos inscritos da newsletter (registro `li_abandonment_campaigns` com `li_campaign_id` NEGATIVO = -id da newsletter, `automation_id` 0); os 17 mil inscritos antigos são `is_baseline` e nunca recebem nada.
- **Recuperação** (`refresh_abandonment_recovery`): compra do mesmo e-mail depois do abandono (7 dias); `recovered_via` = ours (recebeu algo nosso antes) ou other (inclui a nativa). **Quem já tinha comprado (06/12/2026):** a loja grava o abandono com a hora da ÚLTIMA atividade, que vem minutos DEPOIS do pedido, e quem volta ao site depois de comprar vira "produto abandonado"; por isso carrinho/navegação abertos com pedido LI não cancelado nos `abandonment_flows.skip_recent_buyer_days` dias antes (padrão 7 desde 06/12 a pedido do usuário, 0 desliga; tela "Não enviar para quem comprou nos últimos") ou venda do Bling (o pedido do Bling vem sem e-mail/telefone: a função procura no `bling_customers` pelo `cliente_id`) saem como `excluded` com `excluded_reason = 'bought'` (o outro motivo é `recent_contact`). Migrations `20261206000000-002`. **Auditoria 15/12/2026:** o `abandonment-processor` roda `refresh_abandonment_recovery` POR FLUXO logo antes de escolher candidatos (só abandono capturado antes dessa conferência) e junta a mesma pessoa (e-mail ou telefone com/sem 55 e 9º dígito, `abandonment-processor/person.ts`): no máximo 1 mensagem de recuperação a cada 20 h por pessoa, e navegação não sai se carrinho/pedido já falou com ela. Migration `20261215000002`: recuperado cujo pedido foi cancelado/devolvido volta a `done` (e sai a conversão `recovery`); pedido pago ainda não entregue até 45 dias antes também exclui (`bought`); telefone casado com/sem o 9 por `br_phone_loose_key` (embutível). `br_phone_match_key` tem `SET search_path` (não é embutida): não usar em consulta por linha de `li_orders` que roda a cada minuto. Conversão do nosso fluxo entra em `email_campaign_conversions` com tipo `recovery`. Atribuição de campanhas agora: cupom > UTM (`utm_campaign` do pedido = `utm_slug(nome da campanha)`) > clique > abertura.
- **Descadastro em duas vias**: gatilho em `email_suppression_list` → fila `li_marketing_outbox` → remove da newsletter e faz opt-out nas automações (`li_marketing_settings.sync_unsubscribes`, padrão ligado); o contrário (saiu da newsletter da loja) entra na supressão com `source = 'li_newsletter'`, que não volta para a loja.
- **Cupons (livro-razão)**: TODO cupom criado na loja passa por `_shared/coupon-issuer.ts` (`issueCoupon`: reserva o código em `generated_coupons` antes, repete em 429/5xx, troca o código em colisão). Não chame `POST /v1/cupom` direto em módulo novo. `generated_coupons` guarda a origem (`origin_type`: cashback, birthday, reactivation, email_campaign, recovery, welcome, manual, loyalty, imported) e o uso vem do gatilho em `li_orders` (`cupom_desconto.codigo`; cancelado desfaz) e de `refresh_coupon_usage` na sincronização; retorno por origem em `get_coupon_performance` (tela Cupons). Bling/Nuvemshop têm criadores próprios.
- **Regras de contato (Fase N3)**: todo envio de marketing/automação chama `_shared/contact-policy.ts` — `canContact`/`blockedTargets` antes (supressão de e-mail, `contact_blocks` de telefone, limite diário por pessoa em `contact_policies`, prioridade: disparo em massa cede a quem recebeu mensagem de ciclo de vida) e `recordTouches` depois (`customer_touches`). Cashback, lembrete de cashback e aniversário não entram no limite. Módulo novo que envia mensagem a cliente DEVE usar isso. Não cobre conversas do atendimento/IA. E-mail automático promocional fora do motor de campanhas (aniversário, cashback, lembrete) DEVE levar o link de descadastro via `_shared/email-unsubscribe-link.ts` (`unsubscribeFor`).
- **Evento único de pedido (Fase N4)**: `li_orders` emite `domain_events` (`order_ingested`) por gatilho quando o pedido é novo ou muda de status; o cron `domain-event-processor` (1 min) entrega a consumidores idempotentes (`domain_event_deliveries`): cashback, recuperação de abandono, atribuição de campanhas (`domain-event-processor/consumers.ts`). **Não dispare cashback/recuperação direto da sincronização ou do webhook: acrescente um consumidor.** Notificações de status ao cliente seguem inline.
- **Identidade do cliente (Fase N5)**: a pessoa é identificada por `customer_key(email, telefone)` (SQL, igual a `normEmail`/`normPhone` do TS: e-mail minúsculo, senão telefone com 55). **Nunca ligar RFM a clientes pelo `customer_id` do snapshot**: ele vem em dois formatos (uuid de `li_customers.id` ou `li_<id da loja>`); use a chave (view `customer_rfm_latest` = último RFM por pessoa). O seletor de grupos casava só `li_<id>` e perdia 68% das pessoas (1.542 de 4.795).
- **Cashback por crédito (10/11/2026)**: o pedido no status gatilho vira uma linha em `cashback_credits` (consumidor `domain-event-processor/cashback-consumer.ts`; base = produtos − desconto, **sem frete**, `_shared/cashback-rules.ts`) com `release_at` = agora + `release_delay_days`. O cron `cashback-release` (15 min) chama `li-cashback` com `credit_id`, que **reconfere o pedido** (cancelado/devolvido ou cliente em `cashback_exclusions` não ganham) e só então cria o cupom pelo `issueCoupon`: percentual (`max_cart_percent`) com **teto no crédito** (`limite_desconto`, campo da API da loja fora da documentação oficial, validado em produção), pedido mínimo (`min_order_mode` none/fixed/multiple), pessoal (`condicao_cliente: clientes_selecionados` + `clientes: [id da loja]`) e cumulativo. Depois de liberado, se o pedido for cancelado/devolvido o cupom não usado é desativado na loja (`deactivateLiCoupon`: o PUT exige o cupom inteiro). Tudo configurável na tela (Automação → Cashback → seção "Regras de liberação e uso"; extrato e lista de exclusão no menu do cartão). Sem `max_cart_percent` o cupom continua de valor fixo (modo antigo). **Trava de entrega (15/12/2026):** o cupom só sai com o pedido ENTREGUE (status "entregue/retirado" na loja ou etiqueta do Melhor Envio `delivered`, `orderDeliveredAt` em `_shared/cashback-credit.ts`); antes disso o crédito volta a `pending` com `skip_reason` "Aguardando a entrega" e é reconferido a cada 3 h (até 15 dias da compra; depois 1x por dia). O gatilho Pago/Enviado só REGISTRA o crédito. **A carência conta da ENTREGA** (decisão do usuário em 15/12/2026, prazo de arrependimento do CDC): data = a mais cedo entre `me_shipments.delivered_at` e o evento do pedido em "Entregue" (`domain_events`), senão `updated_at_remote`; o `cashback-consumer` reagenda `release_at` quando o pedido vira Entregue e o `li-cashback` remarca (`waitGracePeriod`) se a carência ainda corre. Número sem WhatsApp: não enfileira nem cria lembretes. Motivo: 17 de 46 cupons tinham saído antes da entrega (gatilho Pago/Enviado desde 09/12). **A API da loja não tem DELETE de cupom (405):** cupom de teste fica inativo. Testes de ponta a ponta feitos em produção com config `ZZ` (removida) e tokens estornados.
- **Catálogo WhatsApp com várias fotos (06/10/2026)**: cada produto enviado pode levar até 3 fotos do mesmo produto (`MAX_CATALOG_PHOTOS`; escolha em `components/catalogo/ProductPhotosDialog.tsx`, botão "Fotos n/3" nos produtos selecionados, na conversa e na página Catálogo WhatsApp). `whatsapp-send-catalog` recebe `image_urls` (ordem de envio; `_shared/catalog-images.ts` filtra https, tira repetidas e limita a 3; sem `image_urls` vale `image_url`): por padrão as fotos do produto vão **juntas numa imagem só** (colagem JPEG montada no servidor por `_shared/catalog-collage.ts` com ImageScript para decodificar/codificar; 2 fotos lado a lado, 3 fotos como o álbum do WhatsApp, uma grande à esquerda e duas à direita; a 1ª foto entra no tamanho original, sem ampliar nem recortar, e as outras só são reduzidas com Lanczos3 em `_shared/image-resample.ts`; JPEG qualidade 95. **Armadilha: o `resize` do ImageScript 1.3 só tem vizinho-mais-próximo (serrilha); nunca use `Image.resize` para foto, use `resampleLanczos`**) com nome e preço na legenda; a chave "Juntar fotos numa imagem" (`photo_layout`: `collage` ou `separate`) desliga isso e manda uma mensagem por foto (1ª com legenda, demais sem); se a colagem falhar, cai nas separadas. **A Evolution API 2.3.7 não tem endpoint de álbum** (só `sendMedia`, uma mídia por mensagem), por isso a colagem. **Custo: 1 token por produto**, não por foto. A função para de iniciar produtos novos após 110 s e devolve `skipped` (não cobrado). Fotos do produto: `CatalogProduct.images` (LI: `raw_json.imagens` por `posicao`; Bling: `imagens[].link`).
- **Envio do catálogo em chamadas + popup (06/10/2026)**: a colagem gasta CPU no servidor e o runtime derruba a chamada com **546** ("CPU time hard limit") se uma só requisição montar várias colagens; por isso o front manda **1 produto com colagem por chamada** (foto única: até 4 por chamada) via `components/catalogo/sendCatalogChunks.ts`. A função devolve `results` por produto (`sent|failed|skipped`); o front reenvia sozinho o que falhou (3 rodadas) e o que sobrar fica para "Reenviar N". O envio roda no `CatalogSendProvider` (`contexts/CatalogSendContext.tsx`, acima das rotas no `App.tsx`) com popup (`CatalogSendPopup`: progresso, minimizar, Interromper = termina o produto atual, Reenviar); sobrevive à troca de tela, mas F5/fechar a aba para o envio. Testado em produção: 50 produtos com 3 fotos (182 s) e 50 de foto única (116 s), 0 falhas. **Limite real do runtime (v1.76.2, padrão, medido 04/12/2026): ~3 s de CPU por chamada.** Fotos do nosso Storage (as do Bling, até 2000 px) entram na colagem já reduzidas pelo imgproxy (`collageSourceUrl`: `/render/image/...?width=1200&height=1200&resize=contain`; o imgproxy não amplia; cai na original se falhar): com a original a colagem gastava ~2,3 s e era cancelada (catálogo do Bling não saía).
- **Cupons: vínculo de uso e armadilhas (06/10/2026)**: (1) o índice único (integração, código) tem de ser **completo**, não parcial: o upsert do PostgREST (`onConflict`) não infere índice parcial e o sync salvava 0; (2) `generated_coupons.expires_at` aceita nulo (cupom sem validade); (3) o uso vem dos pedidos: `recompute_coupon_usage(integração, código)` (gatilho `mark_coupon_redeemed`) e `refresh_coupon_usage` guardam primeira data/pedido e o valor TOTAL dos pedidos válidos (antes só preenchiam `used_at IS NULL`, e o sync já marcava `used_at`, então o pedido/valor nunca era ligado); (4) `li_data_inicio` = data de criação na loja (`data_criacao`), que o "Retorno por origem" usa no filtro de período; (5) o sync marca `issue_status = 'issued'`. Não há cron de sync de cupons: cupom criado direto na loja só entra no "Sincronizar"; cupom apagado na loja não sai daqui. Cupons de teste `ZZ...` ficaram inativos na loja.
- **PUT de cupom**: a loja devolve `valor_minimo: ""` e `limite_desconto: null` mas recusa receber de volta (400): omitir os vazios (`li-coupon-update`).

## Notificação de status do pedido (auditada em 12/11/2026)

`_shared/order-notifications.ts` (`processOrderNotificationsInJob`, reexportada por `li-sync-carts.ts`; chamada pelo `updateOrderStatuses` do `li-job-processor` e pelo `processOrder` de pedidos novos) enfileira em `message_queue` e o `message-queue-processor` (cron 1 min) envia. Regras: **reserva antes de enfileirar** em `order_notification_executions` (único por configuração+pedido+canal+tipo+status, índice `uq_order_notif_exec_once`, migration `20261112000001` JÁ APLICADA em 12/11/2026; a chave NÃO usa `rule_id` porque a tela regravava as regras e o histórico perdia o vínculo: agora `replace_order_notification_rules` atualiza pelo nome do status), status comparado sem acento/caixa (`normStatus`; `status_id` das regras não é usado), destinatário só é barrado por supressão/bloqueio (propósito `order_status`, transacional, fora do limite diário), telefone por `normPhone` (DDD 55 ok), `{{rastreamento}}` ausente espera (10 min, depois 30 min até 3 h) em vez de sair "N/A", a validação "status mudou antes do envio" só vale para regra com espera, falha definitiva de destinatário e envio incerto (timeout) não repetem, e a execução liga-se à mensagem por `metadata.execution_id` (sent/failed/cancelled). `email_subject`/`email_body` da regra agora são usados (antes ignorados). Testes: `supabase/functions/tests/order-notifications.test.ts` (banco falso em memória; `deno test --allow-env --allow-net=esm.sh,deno.land`). Recursos: lembrete por regra (`followup_*`, `kind='followup'`, cancelado sozinho se o status mudar), janela de envio em horário de Brasília por configuração (`send_window_*`, padrão 8h–21h; aplicada no `message-queue-processor` via `_shared/send-window.ts`), variável `{{link_rastreio}}`, botão de teste (`order-notification-test`, 1 token), histórico na tela (Automações → Notificação de Pedido) e aviso de saldo baixo (<100 tokens). O polling (`li-sync-orders-status.ts`) confere pedido em aberto a cada 5 min e pedido encerrado (entregue/cancelado/devolvido) 1x por dia; o webhook da LI também notifica (chega antes). **Auditoria 15/12/2026:** aviso de pedido NÃO concluído (cancelado/aguardando/recusado/não aprovado/expirado, `_shared/order-status.ts`) espera 15 min e é cancelado se a mesma pessoa (id da loja, e-mail ou telefone com variantes) fez pedido depois ou tem pedido pago desde 2 dias antes; lembrete é cancelado se o cliente respondeu (`message-queue-processor/superseded.ts`); lembrete e aviso não concluído saem sempre entre 8h e 21h mesmo com a janela desligada; "Entregue" com etiqueta do Melhor Envio entregue há mais de 48 h não sai (aviso atrasado). Resposta 4xx da Evolution = recusada, repete (`isRefusedByProvider` em `_shared/outbound-errors.ts`); só falta de resposta (timeout/conexão cortada) é "envio incerto". **Número da loja caído** (Evolution responde 500/400 "Connection Closed", `isInstanceDown`): a mensagem espera reconectar (10 min por vez, até 72 h, sem gastar tentativa; uma chamada à Evolution por rodada) e o lembrete só sai depois que o primeiro aviso saiu (cancelado se o primeiro não saiu).

## Reativação de clientes (auditada em 12/11/2026)

`reactivation-processor` (cron `*/10 11-23 * * *` UTC = 8h–20h de Brasília; WhatsApp, 5 tokens por mensagem, cupom pelo `issueCoupon`). Quem entra: clientes cuja ÚLTIMA compra **depois de `activated_at`** é mais velha que `inactivity_days` (a tela diz "apenas pedidos feitos após ativação": quem não comprou depois de ativar nunca entra, então a automação só começa a agir `inactivity_days` dias depois das primeiras compras pós-ativação). Estado por cliente em `reactivation-processor/state.ts` (`decideNext`, testado em `tests/reactivation-state.test.ts`): "episódio" = a última compra; execuções de outra compra não contam; no máximo 1 mensagem por dia; ao acabar os passos com limite ilimitado só recomeça depois de `inactivity_days`/`resend_interval_days`; `unreachable` = número sem WhatsApp (nunca mais tenta). Fluxo seguro: reserva a linha em `reactivation_executions` ANTES de cupom/envio (índice único `uq_reactivation_exec_attempt`, migration `20261112000002`, JÁ APLICADA e função publicada em 12/11/2026), erro de provedor/cupom libera a reserva e para a rodada após 3 falhas seguidas, timeout não repete, sem WhatsApp conectado não faz nada. Cupom é PESSOAL (`clientes: [loja_integrada_customer_id]`); `{{validade}}` é a DATA do cupom (dd/mm/aaaa), não os dias; `li_orders.customer_id` é o uuid de `li_customers.id` (a consulta antiga usava a coluna inexistente `loja_integrada_id`). Tela: histórico e resultado (`get_reactivation_results`: voltaram a comprar em até 30 dias e receita) e botão de teste (`order-notification-test` com `kind: 'reactivation'`). A config Use Chronic teve `activated_at` movido para 01/11/2026 a pedido do usuário (valor anterior 12/11/2026 12:38 BRT): só pedidos dessa data em diante entram.

## IA do atendimento (por loja, 07/10/2026)

O `ai-chat` só sabe o que está no banco **do tenant da conversa**; nada de nicho no código. Plano e histórico: memory `PLANO_IA_LOJA.md`.

- **Conhecimento por tenant**: `tenant_business_profiles` (perfil, tom, políticas em `policies` jsonb: shipping, returns, payment, hours, wholesale, warranty, contact) e `tenant_knowledge_docs` (FAQ/guias; busca `fts` em português SEM acento via `immutable_unaccent`). Telas no topo de Atendimentos → Agente IA (`StoreProfileCard`, `KnowledgeDocsCard`; só admin edita). RLS por `get_user_tenant_id`; isolamento testado com tenant ZZ em transação com ROLLBACK.
- **Prompt** (`_shared/ai-chat-ai-caller.ts`): prompt do agente → `ai-chat-store-profile.ts` (perfil + bloco **NÃO CADASTRADO** + `GROUNDING_RULES`) → `ai-chat-knowledge.ts` (RPC `search_knowledge_docs`) → catálogo (`ai-chat-catalog.ts`, RPC `search_available_products`: só ativos com estoque, termos da última pergunta, sem acento) → dados do cliente mínimos (`ai-chat-privacy.ts`: só nome e cidade; cadastro achado por nome/CPF digitado só vale se o telefone for o do contato).
- **Pedidos da Loja Integrada NÃO passam pela IA**: o contexto de pedido/cliente do ai-chat foi escrito com colunas do Bling (`numero`, `situacao_nome`...) e as tabelas `li_*` têm colunas em inglês (`order_number`, `status_name`, `name`, `phone`, JSON em `*_json`). A IA manda o cliente digitar *menu* → "Rastrear pedido" (`bot-engine/order-helpers.ts`, com verificação por CPF).
- **Menu**: botão `delegate_ai` ("Tirar dúvidas sobre produtos") entra em `stage:'ai'` com `context.ai_mode`; `menu` volta. O `bot-engine` só delega se o agente tiver `system_prompt` não vazio. O `ai-chat` usa o agente da conversa → coluna kanban → **caixa de entrada (`inboxes.ai_agent_id`)** → padrão do tenant. A verificação de pedido só inicia com `initialization_only`.
- **Provedor**: Groq no plano gratuito tem **8.000 tokens/min por modelo** (~4 respostas/min). `callAIWithFallback` espera o tempo informado (até 20 s) e tenta de novo uma vez; se ainda falhar o cliente recebe `AI_BUSY_MESSAGE`. Para mais volume: plano Dev da Groq ou segunda credencial. Modelos Groq vivos (07/10/2026): `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b` (Llama/Mixtral foram desativados; `mapModelForProvider` traduz nomes antigos). Nome com prefixo `openai/` NÃO pode ser cortado.
- **Qualidade**: `scripts/ai-golden-set.ts` (18 perguntas: produto, escopo, invenção, privacidade, segurança, perfil; roda contra produção, 1 token cada, limpa o que cria). Os 3 modelos acima passam 18/18 (20b 1,5 s; 120b 1,8 s; qwen 1,2 s). Rodar depois de mexer em prompt, perfil ou catálogo.
- **Armadilhas**: o `ai-chat` lê a pergunta do histórico em `messages` (`sender_type='contact'`), não de `combined_message_content`; para testar, inserir a mensagem (prefixo ZZ) e apagar. Respostas do bot precisam de `direction:'outbound'` (o padrão da coluna é `inbound`). Estoque real da loja é baixo (174 variações com estoque, 1.849 produtos pai inativos).

## Atendimento: regras anti-duplicidade (07/10/2026)

- Webhook do WhatsApp: dedup por `provider_message_id` (indice unico) e corrida de contato/conversa tratada no 23505 (reaproveita o que ja existe). Fila de saida/mensagens/buffer da IA: sempre reivindicar por RPC atomica. Numero sem WhatsApp (Evolution 400 `exists:false`) e falha definitiva e NAO conta no disjuntor (`_shared/outbound-errors.ts`). Mensagem do bot/automacao SEMPRE com `direction:'outbound'`. Auditoria semanal automatica: cron da VPS segunda 04h roda `/opt/spypro-audit/run.sh` (log em `/var/log/audit-atendimento.log`). Alerta de repasse para humano: `useHandoffAlert` (toast, bip, contador no titulo). Inatividade fecha primeiro (condicional) e so depois avisa; conversa de automacao fecha sem aviso.

## Atendimento: número, automação e histórico (16/11/2026)

- **Nono dígito**: celular com e sem o 9 é o MESMO contato (`_shared/br-phone.ts`: `brPhoneVariants`, `pickExactFirst`). O WhatsApp entrega números antigos sem o 9 e a loja grava com o 9. Usado em `wa-webhook-contact-manager.ts` (antes de criar contato, inclusive LID com número real) e `automation-conversation.ts`. Código novo que procura contato por telefone DEVE usar as variantes.
- **Resposta a automação**: conversa `source='automation'` que recebe resposta vai para `pending` + `handoff_mode` (`wa-webhook-ai-routing.ts`); sem resposta em **24h** (`AUTOMATION_REPLY_WINDOW_MS` no `conversation-inactivity-processor`, conta da última mensagem enviada) fecha sem aviso; depois disso o cliente cai no fluxo normal.
- **Histórico unificado**: cada atendimento continua uma linha em `conversations` (CSAT, tempo de resposta e relatórios por atendimento), mas a tela mostra **um card por contato** (`onePerContact`) e a conversa lê as mensagens de TODOS os atendimentos do contato (`hooks/useConversationTimeline.ts`, separadores em `SessionDivider.tsx`). Não reabrir/reaproveitar linha de conversa encerrada.
- **Bling: canais de venda (22/11/2026)**: a mesma conta do Bling atende várias marcas (Outback, Use Chronic, Alma). Por integração: `integrations.bling_store_ids` = canais cujos PEDIDOS entram (NULL = todos; **0 = pedidos sem canal**, lançados à mão) e `bling_product_store_id` = canal cujos PRODUTOS vinculados entram (NULL = todos; o PDV/loja física não tem produto vinculado). Regras em `_shared/bling-channels.ts` (testes `tests/bling-channels.test.ts`): a API filtra pedidos e produtos por `idLoja`, mas **ignora `idLoja=0`** (com "sem canal" a lista vem inteira e o filtro é local). O SERVIDOR lê a escolha salva (o corpo de `bling-sync` não manda mais canais). Janela "De onde puxar do Bling" (`BlingStoreSelectorDialog`) abre sozinha depois de conectar (`?bling_success`) e no menu do cartão. Avisos (webhooks) acham a loja por `bling_connections.bling_company_id`, gravado na conexão via `GET /empresas/me/dados-basicos` (sem ele tudo ficava `ignored`); atendem várias lojas com a mesma conta e respeitam os canais (contato/produto novo fora do escopo é ignorado; só atualiza o que já existe). `findIntegrationId` filtrava por `is_active`, coluna que não existe (a consulta falhava sempre). Migration `20261122000005`.
- **Bling**: a API v3 só aceita `https://api.bling.com.br/Api/v3/...` (`www.bling.com.br` devolve 403). App no portal do Bling: redirecionamento `https://spypro.com.br/auth/bling/callback`, webhook `https://api.spypro.com.br/functions/v1/bling-webhooks`.

## Skills instaladas: uso obrigatório

Skills globais (`~/.claude/skills`): `vercel-react-best-practices`, `web-design-guidelines`, `frontend-design`, `supabase-postgres-best-practices`, `supabase`, `playwright-cli`, `playwright-best-practices`, `find-skills`. **Carregar a skill ANTES de mexer na área dela** (não depois, não só se lembrar):

- Componente, hook, página, performance ou bundle React → `vercel-react-best-practices`.
- Tela nova, layout ou revisão visual/acessibilidade → `frontend-design` (criar) e `web-design-guidelines` (revisar).
- Tabela, migration, RLS, índice, função/gatilho SQL, query lenta → `supabase-postgres-best-practices` (+ `supabase` para Auth/JWT/Realtime/Storage/Cron).
- Edge function, auth-guard, Realtime, Storage → `supabase`.
- Teste de tela/fluxo no navegador → `playwright-cli` e `playwright-best-practices` (testes em produção seguem a regra de guardar e restaurar a configuração do usuário).
- Faltou uma capacidade → `find-skills` (verificar fonte e instalações antes de instalar; nada abaixo de ~1K instalações sem ler o conteúdo).

Se a regra de uma skill conflitar com este arquivo, vale este arquivo.

## Convenções e regras de tamanho

- **Limites**: pages ≤400L, components shared ≤250L, hooks ≤200L, edge `index.ts` ≤500L, `_shared/` ≤300L.
- **CI gate**: `scripts/check-file-sizes.ts` bloqueia PRs que excedem 150% do limite. Workflow em `.github/workflows/ci.yml`.
- **Tipagem**: `any` proibido em fluxos críticos (auth, pagamento, webhook). Use `unknown` + type guard.
- **Tier 1 violadores conhecidos** (decomposição prioritária): `ai-chat/index.ts` (5.5x), `whatsapp-webhook/index.ts` (3.7x), `BlingOrderDetailsDialog`, `BlingProductsContent`, `EnviosContent`, `EmailCampaignFormDialog`, `SalesContent`, `_shared/li-sync-orders.ts`, `melhor-envio/index.ts`, `IntegrationCard`, `useMelhorEnvio`, `OrderNotificationConfigDialog`, `AIAgentBuilder`, `ShipmentDetailsDialog`, `CouponsContent`. Lista completa em `src/FILE_SIZE_RULES.md`.

## Padrões para code que toca DB pesado

- Cascade deletes (`delete_account_data`, `delete_integration_cascade`) excedem o `statement_timeout` de 8s do PostgREST. **Usar conexão DB direta** com `SET LOCAL statement_timeout = 0` dentro de transação. Modelo: `manage-sync-jobs/index.ts` e `delete-account/index.ts`.
- Funções cron-driven que demoram muito: `EdgeRuntime.waitUntil(...)` para retornar 202 imediato e continuar em background. Edge runtime dá ~150s wall time. Modelos: `li-sync/index.ts`, `li-job-processor/index.ts`.

## Comandos úteis

```sh
# Frontend
npm run dev          # http://localhost:8080 (vite)
npm run build        # bundle prod em dist/
npm run lint

# Edge functions (servidor novo)
powershell -File scripts/deploy-functions-vps.ps1 -Only <nome>   # ou sem -Only para todas

# DB direto (psql) — túnel SSH + senha em /opt/supabase/.env (POSTGRES_PASSWORD)
ssh -i ~/.ssh/spypro_vps -L 6543:127.0.0.1:6543 root@37.148.134.55
$env:PGPASSWORD='<POSTGRES_PASSWORD>'; $env:PGCLIENTENCODING='UTF8'
psql -h 127.0.0.1 -p 6543 -U postgres -d postgres

# Servidor
ssh -i ~/.ssh/spypro_vps root@37.148.134.55 "cd /opt/supabase && sh run.sh status"
```

## Plataforma

- Sistema operacional do dev: **Windows 11 Pro** (PowerShell). Bash via Git Bash funciona, mas comandos com redirects POSIX podem falhar — preferir PowerShell ou ferramentas dedicadas (Glob/Grep/Read/Edit).
- Domínios: app em `spypro.com.br`, Chatwoot em `chatwoot.spypro.com.br`, Evolution em `evolution.spypro.com.br`, n8n em `webhook.spypro.com.br`.

## Histórico de migrações importantes

- `20260508000001-005`: cascade delete fixes + RLS DELETE policies
- `20260509000001-002`: sync watchdogs (li-sync e me-sync)
- `20260509000003-004`: `li_sync_state.total_count` + RLS realign
- `20260509000005`: realtime publication populada (16 tabelas + REPLICA IDENTITY FULL)
- `20260509000006`: cron auth pós-migração (anon JWT → `get_internal_headers()`)
- `20260509000007-008`: timeout extension em crons lentos
- `20260509000009`: bulk-li-status-update-cron auth fix
- `20260509000010-011`: aposentar feature de carrinho abandonado (reativada em 05/10/2026 pela API de Marketing da loja: migrations `20261004000011+`, seção "API da Loja Integrada")
- `20261003000001`: bloqueio de novos cadastros em `auth.users`
- `20261003000002`: repara textos padrão com dupla codificação (UTF-8 lido como cp1252)
- `20261003000003`: cron diário de limpeza do histórico dos crons
- `20261003000004`: `public.functions_base_url()` — URL das funções deixa de ficar fixa em crons/funções SQL
- `20261004000001`: métricas de e-mail marketing: `email_campaign_conversions`, `refresh_email_campaign_attribution(tenant)` (cron a cada 15 min), `get_email_campaign_performance/_conversions/_top_links`. Compra atribuída a UMA campanha: cupom > clique > abertura (janela `attribution_window_days`, padrão 7); pedidos cancelados/devolvidos não contam; só recalcula campanhas ativas (janela+7 dias) porque `email_events` é apagado aos 90 dias
- `20261004000004`: envio de campanhas em fila: `email_send_queue` (um registro por destinatário), `claim_email_send_batch` (lotes sem repetir destinatário), trava `email_campaigns.send_lease_until` e cron `email-send-watchdog` (1 min) que devolve à fila o que ficou preso e reativa campanhas paradas. `email-campaign-send` só prepara a fila e responde 202; `processor.ts` envia em lotes (4 conexões SMTP, limite por segundo da integração), continua sozinho em outra chamada e é retomável (pausar/retomar, queda do runtime). Envio de e-mail usa `_shared/mime-safe.ts` (base64 + Reply-To correto; o quoted-printable do denomailer corrompe acentos e gera =20)
- `20261004000005`: `email_events.event_type` aceita também `bot_open`/`bot_click` (robôs: Apple MPP, escaneadores; `_shared/email-bot-filter.ts`), `test_open`/`test_click` (e-mail de teste, token `is_test`) e `delivered`; as métricas filtram só `open`/`click`, então robôs e testes ficam de fora
- `20261004000006`: `get_li_showcase_products(modo, limite, dias)` — vitrine automática do editor de e-mail (mais vendidos por produto pai, lançamentos, promoção)
- `20261004000007`: `email_campaigns.skip_recent_days` + `get_recent_email_recipients` (só service_role): a campanha pula quem recebeu e-mail nos últimos N dias
- `20261004000008`: `get_email_health(tenant, dias)` — saúde do envio (falhas, descadastros, bounce/reclamação, campanhas travadas)
- `20261004000009`: cupons — `generated_coupons` ganha `li_ativo/li_valor_minimo/li_quantidade_por_cliente/li_cumulativo` e índice único (integração, código); `email_campaigns.unique_coupon` + tabela `email_campaign_coupons` (cupom único por destinatário); a atribuição de compra reconhece esses códigos. Formato real da API de cupom da LI: `_shared/li-coupons.ts` (tipos porcentagem|fixo|frete_gratis, validade AAAA-MM-DD, quantidade, quantidade_por_cliente). A API recusa rajadas (HTTP 429): criar com poucas conexões
- `20261004000010`: teste A/B com vencedor automático: colunas `ab_auto_winner/ab_winner_*`, `get_ab_winner_candidates()` e cron `email-ab-winner` (10 min, função `email-ab-winner`). A variante "W" (resto da lista) sai com o assunto de maior abertura e exclui quem recebeu A ou B
- `20261004000011`: recuperação de abandono: `abandonment_flows`, `li_abandonment_campaigns`, `abandonment_flow_sends`, `li_native_toggle_log`, `email_campaigns.flow_kind/flow_step`, `utm_slug()`, atribuição por UTM, `refresh_abandonment_recovery()`, `get_abandonment_funnel()`, crons `abandonment-capture` e `abandonment-processor`
- `20261004000012`: `abandonment_flows.enabled_at` (só atende abandonos depois de ligado) e `native_optout_at`
- `20261004000013`: fluxo `welcome`, newsletter da loja (`li_newsletter_subscribers`, `li_newsletter_scan_state`), lista de espera (`li_waitlist_snapshots`, `get_waitlist_panel`), descadastro em duas vias (`li_marketing_settings`, `li_marketing_outbox`, gatilho), índice de e-mail em `li_orders`, crons `li-newsletter-sync`, `li-marketing-outbox`, `li-waitlist-sync`
- `20261004000014`: audiência "newsletter" (novos inscritos) em `estimate_email_audience`
- `20261005000003`: `flow_kind = 'system'` (campanhas de sistema que guardam o token de descadastro dos e-mails automáticos)
- `20261005000001-002`: registro único de contatos (`customer_touches`, `contact_policies`, `get_contact_blockers`, `get_touch_summary`) e arquivamento de etapas de fluxo órfãs
- `20261004000016-017`: livro-razão de cupons (`origin_*`, `issue_status`, gatilho `mark_coupon_redeemed`, `get_coupon_performance`, `refresh_coupon_usage`, `cleanup_pending_coupons`)
- `20261005000004`: evento único de pedido (`domain_events`, `domain_event_deliveries`, gatilho em `li_orders`, `claim_domain_events`, cron `domain-event-processor`)
- `20261005000009` e `20261005000010`: 233 policies `TO public` passaram a `TO authenticated` (ficam públicas de propósito só `instagram_quick_automation_templates` e `token_plans`; anon não tem privilégio nessas tabelas) e EXECUTE revogado das 3 funções de gatilho (`emit_order_ingested`, `mark_coupon_redeemed`, `enqueue_li_unsubscribe`)
- `20261005000008`: limite de taxa dos endpoints públicos (`public_rate_limits`, `check_rate_limit`, `_shared/rate-limit.ts`): descadastro 300/min por IP e no máximo 20 tokens inexistentes em 10 min; clique 600/min por IP (429) e 20 tokens inválidos em 10 min; pixel de abertura 600/min (acima disso só deixa de gravar). Falha aberta: se o banco não responder, o endpoint segue funcionando
- `20261003000008` e `20261005000007`: RLS initplan (chamadas de `auth.uid()`/`get_user_tenant_id`/`has_module_permission` envolvidas em `(SELECT ...)` para avaliar uma vez por consulta, com prova de equivalência dentro da migration; aplicar com `psql --single-transaction`) e 5 índices duplicados removidos. Medido em produção: `me_shipments` (4.178 linhas) de 57–70 ms para 12 ms; paginação 15 → 3 ms
- `20261005000006`: painéis cruzados (`get_customer_communication`, `get_message_performance`)
- `20261005000005`: identidade do cliente (`customer_key(email, telefone)`, view `customer_rfm_latest`, correção de `get_rfm_audience_li_customers`)
- `20261006000001-003`: cupons — índice único completo, `expires_at` nulo, `recompute_coupon_usage` + `refresh_coupon_usage` por pedidos (valor total) + `get_coupon_performance` (desconto por uso) + índice de código de cupom em `li_orders`
- `20261007000003-006`: IA por loja — `tenant_business_profiles`, `get_catalog_summary()`, `tenant_knowledge_docs`, extensão `unaccent` + `immutable_unaccent`, RPCs `search_available_products` e `search_knowledge_docs` (só service_role)
- `20261007000009-010`: atendimento sem duplicidade — indice unico de conversa aberta por (contato, origem); `claim_outbound_queue`/`claim_message_queue`/`claim_ai_buffer` (reivindicacao atomica com SKIP LOCKED; processador NUNCA le e depois marca); `add_message_to_buffer` com uuid; indice de `client_message_id` em messages (send-message idempotente). Teste: `scripts/audit-atendimento.ts` (19 cenarios, contato falso DDD 00, roda na VPS)
- `20261007000011-013`: Instagram atomico (`claim_instagram_outbox/deliveries`, unicos em threads/mensagens, mensagem gravada ANTES dos gatilhos), bucket privado `chat-media` (midia do cliente baixada da Evolution por `_shared/wa-webhook-media.ts`; `messages.media_url` guarda o CAMINHO, o painel assina a URL), `get_atendimento_health` (cartao Saude do atendimento em Canais)
- `20261004000015`: grupos de clientes da loja (`li_group_jobs`, `li_group_job_items`, `get_rfm_audience_li_customers`, cron `li-group-jobs`)

## RFM incremental (14/11/2026)

`customer_rfm_snapshots` e `customer_rfm_category_snapshots` guardam só a situação ATUAL (1 linha por cliente / cliente+categoria, índices únicos `uq_rfm_snapshot_customer` e `uq_rfm_category_snapshot_customer`); `rfm-calculator` (cron `rfm-daily-calculation`, 07:00 UTC) faz **upsert no lugar**, então o `id` do snapshot é estável (`rfm_audience_members.snapshot_id` tem FK com cascade) e todas as linhas têm `reference_date` = último cálculo (os leitores "última data + filtro" seguem valendo). Histórico leve: `rfm_history_daily` (contagem por segmento/dia, base do gráfico de evolução e dos alertas) e `rfm_segment_changes` (migração entre segmentos; RPC `get_rfm_migration`). Públicos: `rfm_refresh_audience(audience_id)` recalcula os membros no banco (usada pela tela e pelo cálculo diário). **Nunca baixe linhas de snapshots no navegador para agregar**: use `get_rfm_history`/RPCs (a tela baixando 200 mil linhas esgotou o pool do PostgREST: PGRST003/504). Backup anterior: `/opt/backups/rfm_snapshots_pre_refactor_20261114.sql.gz` na VPS. Migrations `20261114000001-005`.

## Links curtos do carrinho (14/11/2026)

`{{cart_url}}` dos fluxos de recuperação aponta para `<loja>/carrinho/produto/adicionar?<id produto>=<qtd>&...` (mesmo destino do `/r/xxxx` da própria loja, que a API não entrega); `_shared/abandonment-render.ts` (`cartUrl`). Quando a loja tem `integrations.metadata.short_link_base` (hoje `https://r.usechronic.com.br`), o processador troca por link curto `<base>/<código de 7 letras>` (`_shared/short-links.ts`, tabela `short_links`, TTL 30 dias; vencido cai na tela do carrinho; código determinístico por abandono, HMAC). Redirecionador = edge function pública `r` (`verify_jwt=false`, limite 600/min por IP, `short_link_hit` conta cliques). Roteamento: arquivo `/etc/easypanel/traefik/config/shortlink.yaml` na VPS (Host `r.usechronic.com.br` → `supabase-gateway:8000` com prefixo `/functions/v1/r`, certificado Let's Encrypt; DNS A `r` → IP da VPS na Cloudflare, proxy desligado). Domínio curto novo de outra loja = novo Host nesse yaml + `short_link_base`. Migration `20261114000006`.

## Página de pré-venda / grupo VIP (22/11/2026)

**Modo `group` (o da Outback, desde 22/11 à tarde):** formulário curto igual ao da página antiga `fimdaout` (nome, WhatsApp, e-mail → etapa opcional de tamanhos camiseta/calça/tênis → grupo), gravado na MESMA planilha do Google pelo Apps Script (`presale_pages.sheet_url`, GET com `name, phone, email, shirtSize, pantsSize, shoeSize`; 2ª chamada só se preencher tamanho) a partir do SERVIDOR (`presale-signup/sheet.ts`, resultado em `sheet_status`) + cópia em `presale_signups`; não cria cliente na loja. **Modo `register` = página de cadastro `/cadastro/:slug`** (`pages/Cadastro.tsx`, `components/presale/RegisterForm.tsx`; link mandado no atendimento do WhatsApp): nome, e-mail, WhatsApp, nascimento, CPF e endereço (CEP pelo ViaCEP) → **contato no Bling** da loja (`presale-signup/bling-contact.ts`: busca por `numeroDocumento`; se não existir cria tipo F, `indicadorIe` 9, tipo de contato "Cliente"; contato que já existe NÃO é alterado porque o PUT do Bling substitui o cadastro inteiro); resultado em `presale_signups.bling_status/bling_contact_id/bling_error`. Cliente criado só na LI NÃO chega ao Bling (a LI leva cliente junto com pedido). O mesmo slug pode ter página de grupo e de cadastro (`presale_pages` único por slug+mode; POST/GET com `kind`). Migration `20261122000003`. A parte abaixo sobre criar cliente na LI foi removida do código em 22/11 (fica no histórico do git).

Rota pública `/vip/:slug` (`pages/PreVenda.tsx`, visual da OUT/BACK! copiado do repo `fimdaout`; `components/presale/`). Configuração por página em `presale_pages` (slug, tenant, integração LI, `whatsapp_group_url`, `li_group_id` nulo = grupo padrão da loja, `is_active`); cadastros em `presale_signups` (um por página+e-mail, `li_status` pending/created/existing/failed). Edge function pública `presale-signup` (8 envios/10 min por IP, campo isca `website`): valida, grava, procura o cliente na loja por e-mail (`/v1/cliente/search?cliente_email=`) e só cria se não existir (`POST /v1/cliente`); se a loja falhar, a pessoa entra no grupo do mesmo jeito e o erro fica em `li_error` (reenvio do mesmo e-mail tenta de novo). **A LI exige CPF para pessoa física** (sem `tipo` devolve 500); grupo de clientes não se cria pela API (só no painel). Cliente criado pela API não tem senha (usa "esqueci a senha" na loja). Migration `20261122000001`. Meta Pixel por página (`presale_pages.meta_pixel_id`, devolvido no GET como `metaPixelId`): carregado pelo bundle (`components/presale/metaPixel.ts`: PageView ao abrir, Lead ao concluir a etapa 1) porque a CSP de produção (`nginx-security-headers.conf`) proíbe script inline; a CSP libera `connect.facebook.net` (script) e `www.facebook.com` (connect). Migration `20261122000004`. **API de Conversões da Meta (22/11/2026)**: o Lead da página do grupo sai também do servidor (`presale-signup/meta.ts` → `_shared/meta-capi.ts`, Graph v23.0, em segundo plano) com o MESMO `event_id` do `fbq` (desduplicação), e-mail/telefone/nome/external_id em SHA-256 + IP, navegador, `_fbp`/`_fbc` (ou `fbclid`). Token por página CIFRADO em `presale_pages.meta_capi_token_encrypted` (`encrypt_secret`; só service_role decifra); `meta_test_event_code` opcional para a aba Testar eventos; resultado em `presale_signups.meta_capi_status/error`. Migration `20261122000006`. **Subdomínios da loja (22/11/2026)**: `grupovip.lojaoutback.com.br` (grupo) e `cadastro.lojaoutback.com.br` (cadastro) servem o MESMO app, mas o nginx (`map $host $spa_index`) entrega `outback-vip.html`/`outback-cadastro.html` (gerados por `scripts/brand-pages.mjs`: título, favicon `/outback/favicon.ico`, prévia `og.jpg`/`og-cadastro.jpg`) e o app (`brandHosts.ts` + `BrandApp.tsx`) só monta a página daquele host na raiz. Host novo = entrada em `brandHosts.ts`, `nginx.conf`, `brand-pages.mjs` + DNS (Cloudflare) + domínio no app do EasyPanel. A raiz `lojaoutback.com.br` NÃO é nossa (página antiga). CORS: o Envoy só reflete as origens spypro; as outras passam e `presale-signup` responde `*`. Páginas Outback: `https://spypro.com.br/vip/outback` (grupo) e `https://spypro.com.br/cadastro/outback` (cadastro).

## Lucro real (aba do Dashboard, 29/11/2026)

Aba "Lucro real" no `/dashboard` (só dono/admin): DRE do mês, evolução de 6 meses, lucro de cada pedido e custos fixos. Migration `20261129000001_lucro_real.sql`.
- **A API da Loja Integrada NÃO informa a taxa do pagamento nem o valor do plano** (spec oficial conferida; `amount.fees` só existe em `/v1/integration/sales`, que é entrada de hub). O pedido traz a forma (`raw_json.pagamentos[0].forma_pagamento.codigo`), o valor e `parcelamento.numero_parcelas`: a taxa sai de `profit_payment_fees` (por tenant + origem `li`/`bling` + código da forma: % + R$ fixo + % por parcela extra, só quando a LOJA paga o parcelamento; valor pago > total = cliente pagou juros = sem acréscimo). Plano da loja, aluguel, CRM, marketing... = `profit_fixed_costs`.
- Custo do produto: `li_order_items.raw_json.preco_custo` (custo no dia da venda) → `li_products.cost_price`; Bling: `bling_order_items.preco_custo` → `bling_products.preco_custo`. Frete pago: etiqueta do Melhor Envio (`me_shipments.price`, pelo `li_order_id` OU, sem vínculo, por `external_order_number` = número do pedido) → `profit_shipping_costs` (custo fixo por forma de envio) → valor cobrado do cliente; retirada = 0; frete grátis sem etiqueta = `profit_settings.free_shipping_cost`. Impostos %, comissão da plataforma % (só LI; Bling usa `taxa_comissao`) e embalagem por pedido em `profit_settings`.
- Receita = mesmas regras do dashboard (`li_status_is_sale`; Bling `bling_status_is_sale` e NOT `bling_order_is_li_copy`). **Mudou regra de receita → mudar nas 4 funções**: `get_dashboard_stats`, `get_dashboard_health`, `get_sales_analytics` (aba Vendas, migration `20261129000003`; antes a tela somava o Bling inteiro no navegador) e `profit_order_lines`.
- **Token do Melhor Envio (15/12/2026)**: o de acesso vale 30 dias; `_shared/me-token.ts` (`ensureFreshMeToken`, chamado pelo cron `me-job-processor`) renova pelo refresh token com menos de 5 dias; vencido e sem renovar grava `integrations.error_message`. Até 15/12 nada renovava (venceu 10/12 e rastreio/Entregue/cashback pararam calados). A data de entrega vem de `delivered_at` da API (o código lia `delivered_date`, inexistente, e gravava a hora da sincronização).
- **Vínculo da etiqueta do Melhor Envio (29/11/2026)**: o gatilho `trg_me_shipments_link_order` (migration `20261129000002`) preenche `li_order_id` (senão `bling_order_id`) de toda etiqueta sem vínculo pelo `external_order_number`. Antes só a sincronização completa ligava; os crons (`me-job-processor`, `_shared/melhor-envio-cron.ts`) gravavam sem vínculo e a conferência ME→LI (`reconcileLojaIntegradaStatus`, só etiquetas ligadas) parava de marcar "Pedido Entregue" na loja.
- Custo fixo recorrente é versionado por mês (`starts_on`/`ends_on`, sempre dia 1): `save_profit_fixed_cost` fecha a linha antiga no mês anterior quando o valor muda; `remove_profit_fixed_cost` apaga se começou no mês, senão encerra. O lucro de meses passados não muda.
- RPCs: `get_profit_report(tenant, mês)` (jsonb: months[6], orders[≤400], payment_methods, shipping_methods, fixed_costs, coverage, missing_cost_products), `save_profit_settings`, `save_profit_fixed_cost`, `remove_profit_fixed_cost` (SECURITY DEFINER, checam `is_tenant_admin`); `profit_order_lines` é interna (sem EXECUTE para authenticated). Tabelas `profit_*` sem acesso direto pela API.
- `bling_formas_pagamento`: nome/taxas das formas do Bling (o pedido só traz o id), atualizada 1x/dia no início da sync completa de pedidos (`_shared/bling-payment-methods.ts`).

## Notificações no celular (Web Push, 30/11/2026)

App instalável (`public/manifest.webmanifest`, `start_url` /dashboard) + service worker `public/sw.js` (SÓ push, sem cache de páginas; nginx serve `sw.js` e o manifest com `no-cache`). No iPhone só funciona com o SpyPro aberto pelo ícone da Tela de Início (iOS 16.4+); atalho criado antes do manifest precisa ser apagado e criado de novo. As páginas de loja (`brand-pages.mjs`) saem SEM o manifest. Migration `20261130000001`.
- **O que avisa** (gatilhos só gravam na fila `push_outbox`; erro nunca quebra sync/webhook): venda = pedido que ENTRA em status de venda (mesma regra do dashboard; LI `trg_push_li_sale_insert/_update`; Bling `trg_push_bling_sale`, fora as cópias da LI; com número de loja espera 10 min e reconfere a cópia no envio), só pedido de até 7 dias, 1 aviso por pedido (`dedupe_key`). Pedido "pagamento na entrega" da LI (Outback `proxy-entrega-v1-entrega`, Use Chronic `entrega`) avisa **já na compra** (entra "Pagamento em análise"; texto termina em "· pagamento na entrega"; decisão do usuário em 02/12, migration `20261202000002`); só o aviso muda: a receita do dashboard/Vendas/Lucro real continua contando o pedido só quando pago. As funções do WHEN dos gatilhos da LI (`push_li_order_notifies`, `push_li_is_cod`) rodam com o papel de quem grava o pedido (service_role da sincronização): **não revogar EXECUTE**, senão a gravação de pedidos falha. Atendimento = conversa ENTRA em `pending` (`trg_push_handoff`, só `UPDATE OF status`) e mensagem do cliente em conversa `pending` ou `open` + `handoff_mode` (`trg_push_inbound_message`); no máximo 1 aviso por conversa a cada 2 min (tag `conv-<id>`); com `assigned_to`, só o responsável recebe. **Troca de responsável não avisa** (até 02/12 o `send-message`, que atribui a conversa a quem responde, gerava "pediu atendente" para a própria pessoa e o aviso falso ainda segurava o aviso real da próxima mensagem; migration `20261202000001`).
- **Quem recebe** (`get_push_targets`): dono/admin da loja; membro com permissão `sales`/`dashboard` (venda) ou `conversations` (atendimento). Cada aparelho tem chaves vendas/atendimento (`push_subscriptions.notify_*`). O mesmo aparelho pode receber de várias contas (entrar em cada uma e ativar); a renovação automática (`usePushKeepAlive`, no MainLayout) só vale para a conta que ativou (marca no localStorage).
- **Envio**: edge function INTERNAL `push-dispatch` com `_shared/web-push.ts` (RFC 8291 aes128gcm + VAPID ES256 só com WebCrypto; `tests/web-push.test.ts` confere com o exemplo oficial do RFC byte a byte), chamada na hora pelo ouvinte `spypro-push-listener` (o gatilho `trg_push_outbox_kick` faz `NOTIFY push_outbox`; ver "Ouvinte" abaixo) e pelo cron `push-dispatch` (1 min, pelo pg_net, só com fila pendente: rede de segurança, retentativas e avisos com espera). 404/410 do serviço de push apaga o aparelho (20 falhas seguidas também); fila apagada aos 30 dias; aviso parado expira (venda 6 h, resto 1 h).
- **Chaves VAPID**: `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`/`VAPID_SUBJECT` em `/opt/supabase/functions.env` e a pública também em `src/lib/push.ts` (mesmo par). Env novo exige `docker compose up -d functions`: o restart do `deploy-functions-vps.ps1` NÃO relê o `env_file`. Trocar o par = todos os aparelhos ativam de novo.
- **Tela**: Configurações → Notificações → "Notificações no celular" (`PushNotificationsCard`: ativar neste aparelho, chaves, Enviar teste com o resultado do serviço de push, desativar). No iPhone a inscrição TEM de nascer do toque: o service worker é registrado ao abrir a tela e o botão chama `pushManager.subscribe` direto, sem `await` antes. Tocar na notificação abre `/sales/<integração>` ou `/atendimentos?c=<conversa>` (Atendimentos lê `?c=`). RPCs do app: `save_push_subscription`, `remove_push_subscription`, `get_push_status`, `send_push_test`, `get_push_test_result` (tabelas sem acesso direto; endereço do aparelho só de serviços conhecidos: Apple, FCM, Mozilla, Windows).
- **Teste sem celular**: `scripts/push-e2e/` (o serviço de push da Mozilla faz o papel do aparelho e decifra o aviso; rodar na VPS). `new Notification()` não existe no iPhone: `useWebNotifications` ignora o erro.
- **Ouvinte (01/12/2026, migration `20261201000001`)**: o `pg_net` roda em lote junto com os crons (o lote espera o pedido mais lento; há crons com prazo de 90 s) e o aviso levava ~30–47 s. Agora o gatilho faz `pg_notify('push_outbox','kick')` e o container `spypro-push-listener` (VPS, `/opt/spypro-push-listener`; código em `scripts/push-listener/`: Deno 1.46.3 + postgresjs, papel `push_listener` que só faz LISTEN/NOTIFY) chama o `push-dispatch` na hora: medido 0,6 s até o aparelho. Vigia: ping pelo próprio canal a cada 1 min; sem retorno em 3 min o processo sai e o Docker reinicia. Ouvinte fora do ar = o cron de 1 min envia (mais lento, nada se perde). Instalar/atualizar: `scripts/push-listener/install.sh` (o cabeçalho tem o comando); **trocou o `CRON_SECRET` → rodar o `install.sh` de novo**. Log: `docker logs spypro-push-listener` (só registra envio ou erro).
- **Validado**: iPhone (iOS 18.7) com o app fechado, nas 2 lojas (teste e conversa pendente simulada, 30/11). **Android** (Chrome/Edge/Samsung Internet = FCM; Firefox = Mozilla) usa o mesmo caminho e não precisa instalar, mas não foi testado em aparelho real. Ícone da barra de status do Android: `public/badge-96.png` (silhueta branca do espião, `badge` no `sw.js`; o Android só usa a transparência).

## Origem das vendas (aba do Dashboard, 03/12/2026)

Aba "Origem das vendas" no `/dashboard` (todos que veem o painel; `caller_has_tenant`): de onde veio cada venda paga da Loja Integrada. Migration `20261203000001_sales_origin.sql` (RPC `get_sales_origin(tenant, dias)` + `br_phone_match_key`); front em `components/dashboard/origin/`, `hooks/useSalesOrigin.ts`, `lib/sales-origin.ts`.
- **A Loja Integrada guarda no pedido SÓ `raw_json.utm_campaign`** (sem source/medium/gclid) e na Use Chronic só desde 12/11/2026 (antes nenhum pedido tem origem). Por isso o valor da campanha tem de dizer o canal sozinho.
- **Ordem de confiança** (um canal por venda): cupom pessoal do CRM (`generated_coupons.origin_type`) > etiqueta do link (`utm_campaign`: número = Google Ads, `GoogleMerchant` = link do produto no feed, `crm-*`, `*-crm` = nossa recuperação, `carrinho|produto|pedido-abandonado` = e-mail nativo da loja, slug de `email_campaigns.internal_name` = e-mail marketing, `instagram-*`, `whatsapp-*`, `google-perfil-*`) > mensagem nossa (`customer_touches`, menos `order_status`) ou conversa iniciada pelo cliente (`conversations.source='organic'`) nos 15 dias antes = "provável" > cupom da loja sem origem > sem rastro. Casa a pessoa por e-mail OU telefone (DDD + 8 últimos dígitos). Receita = `li_status_is_sale` + `totals_json.total` (mesma regra do dashboard).
- **Links das automações saem marcados** por `_shared/store-link-utm.ts` (`tagStoreLinks`, testes `tests/store-link-utm.test.ts`): aniversário `crm-aniversario`, cashback `crm-cashback`, lembretes `crm-cashback-lembrete`, reativação `crm-reativacao`, disparo em massa `crm-disparo-<nome>`, abandono por WhatsApp `carrinho|navegacao|pedido-abandonad*-crm`/`boas-vindas-crm`. Só marca links do domínio de `integrations.metadata.store_url` (sem www; não mexe em e-mail, link curto `r.`, outro domínio) e nunca troca um `utm_campaign` que já exista. Os modelos da Use Chronic também foram editados no banco com a etiqueta (backup `/opt/backups/utm_templates_20261203.json` na VPS). Módulo novo que manda link da loja ao cliente DEVE passar o texto por `tagStoreLinks`.
- **GA4 como pista (07/12/2026, migration `20261207000001_sales_origin_ga4.sql`)**: o cron `ga4-order-sources` (6 h, 10 dias para trás; INTERNAL, só a loja de `GA4_TENANT_ID`) lê no GA4 a origem da visita de cada compra (`transactionId` = número do pedido; fica a linha de receita positiva, o refund que o CRM manda sai como linha negativa "(not set)" e é descartado: `ga4-order-sources/rows.ts`, testes `tests/ga4-order-sources.test.ts`) e grava em `ga4_order_sources` (RLS sem policies; só a RPC lê). `ga4_origin_channel()` traduz em canal (google+cpc = `google_ads`, organic = `busca_gratis`, social, referral = `outro_site`, etiquetas `crm-*`); direto/(not set) = NULL. Entra na ordem DEPOIS da mensagem nossa e ANTES do cupom da loja, como "provável" (evidência `ga4`): o GA4 repete a última origem não-direta numa visita direta (ex.: 9986 veio do WhatsApp de carrinho com cupom e o GA4 diz anúncio de marca). Primeira carga: 40 dias, 54 compras; 4 das 11 vendas sem origem desde 12/11 ganharam canal. Ressalva: o GA4 não registra todas as compras (a tag da loja falha em algumas).
- **Gerador de link** na aba (`TaggedLinkBuilder`) para o que o lojista posta à mão (bio/stories/direct do Instagram, status/grupo/atendimento do WhatsApp, Perfil da empresa no Google, outro). Não cobre quem digita o endereço ou volta depois por outro caminho; não se sabe se a loja guarda a 1ª ou a última etiqueta entre visitas diferentes.
