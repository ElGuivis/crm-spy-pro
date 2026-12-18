# Edge Function Security Classification

Every edge function MUST fall into one of four categories.
When creating a new function, classify it here and apply the correct auth pattern.

## 🔒 AUTHENTICATED (user JWT required)
Auth pattern: `requireUserAuth(req)` or manual `getClaims()` + `get_user_tenant_id`
All resource lookups MUST include `.eq('tenant_id', authTenantId)`.

| Function | Notes |
|----------|-------|
| ai-assist | User-initiated AI summary |
| ai-default-provider | User manages AI default provider |
| ai-provider-validate | User validates AI key |
| bling-stores | User lists stores |
| bling-coupon-create | User creates coupon (Bling) |
| bling-coupon-sync | User syncs coupons (Bling) |
| nuvemshop-coupon-create | User creates coupon (Nuvemshop) |
| nuvemshop-coupon-sync | User syncs coupons (Nuvemshop) |
| nuvemshop-oauth | User initiates Nuvemshop OAuth |
| create-team-member | Admin creates invite |
| delete-account | User deletes own account |
| email-campaign-send-test | User sends test email |
| ga4-monthly | User reads the monthly GA4 report; only for the tenant that owns the GA4 property |
| order-notification-test | Admin (`is_tenant_admin`) sends 1 test message (order status / reactivation); costs 1 token |
| evolution-api | User manages WhatsApp instances |
| get-store-statuses | User checks store status |
| google-ads-ai | Admin lista as IAs integradas e pede o parecer do consultor com IA (tela Google Ads) |
| google-ads-apply | Admin aplica/desfaz recomendacoes no Google Ads (unica funcao que escreve na conta; tela Google Ads) |
| google-ads-settings | Admin edita o teto mensal de gastos do Google Ads (tela Google Ads) |
| instagram-block-user | User action |
| instagram-create-cta-link | User action |
| instagram-delete-comment | User action |
| instagram-generate-deep-link | User action |
| instagram-hide-comment | User action |
| instagram-list-media | User lists channel media |
| instagram-move-thread-to-spam | User action |
| instagram-oauth | User initiates OAuth |
| instagram-publish-flow-version | User action |
| instagram-unblock-user | User action |
| instagram-upsert-ice-breakers | User action |
| instagram-upsert-persistent-menu | User action |
| instagram-upsert-welcome-ad-flow | User action |
| li-coupon-create | User creates coupon |
| li-coupon-sync | User syncs coupons |
| li-coupon-update | User updates coupon
| li-customer-groups | User changes store customer groups (preview/confirm/undo)
| li-marketing | User reads/toggles the store native recovery automations
| li-validate | User validates integration |
| manage-credentials | Admin manages AI secrets |
| manage-smtp | Admin manages SMTP credentials |
| manage-sync-jobs | Admin manages sync jobs and integrations |
| send-email | User sends email |
| send-message | User sends WhatsApp message |
| shipping-labels | User with `sales` permission lists Enviali/Melhor Envio labels, downloads label/DACE PDFs (proxy, ME link anti-SSRF) and marks them printed (`mark_shipping_labels_printed`, service_role) |
| whatsapp-send-catalog | User action |

## 🔄 HYBRID (user OR internal — validated in-code)
Auth pattern: `requireUserOrInternalAuth(req)` or manual JWT + state-based fallback
Called from frontend with user JWT, from cron/workers with service_role, or from OAuth
callbacks with state-based validation.

**Trust boundary rules for HYBRID functions:**
- User calls: tenant_id resolved from JWT, never trusted from body. A user call must name the resource it
  operates on (`integrationId` / `jobId`) and that resource must belong to the user's tenant; the "global"
  sweep mode (all tenants) is for internal/cron callers only (see `bling-job-processor`,
  `bling-products-job-processor`)
- Internal calls: tenant_id from payload (caller already verified)
- State-based calls (OAuth exchange): tenant_id from DB-validated state record

### §ES256 Gateway Note

This project uses ES256 signing-keys for JWTs. The Supabase gateway only validates
HS256 tokens, so `verify_jwt = true` causes `401: Invalid JWT` errors. Therefore,
**all functions use `verify_jwt = false`** and enforce authentication in-code via
`requireUserAuth()`, `requireUserOrInternalAuth()`, or `requireInternalAuth()`.

All HYBRID functions use `verify_jwt = false` (see §ES256 Gateway Note below).
Internal callers use `Authorization: Bearer <service_role_key>` or `x-cron-secret`.

| Function | Frontend Caller | Internal Caller |
|----------|----------------|-----------------|
| bling-job-processor | `useBlingSync.ts` | cron via li-job-processor (service_role) |
| bling-products-job-processor | `useBlingSync.ts` | `bling-sync-products.ts` (service_role) |
| bling-sync | `useBlingSync.ts` | cron, shared helpers (service_role) |
| bulk-campaign-processor | `BulkCampaigns.tsx` | `schedule_bulk_campaigns()` Postgres fn (cron #33) |
| google-ads-diagnose | tela Google Ads (usuario: 1 conta do proprio tenant) | cron `google-ads-diagnose` (service_role: todas as contas) |
| google-ads-strategist | tela Google Ads (admin: 1 conta do proprio tenant) | — (so sob demanda; interno via service_role) |
| google-ads-economics | tela Google Ads (admin: 1 conta do proprio tenant) | cron `google-ads-economics` (service_role: todas as contas) |
| google-ads-offline-conversions | tela Google Ads (admin: 1 conta do proprio tenant) | cron `google-ads-offline-conversions` (service_role: todas as contas) |
| google-ads-outcomes | tela Google Ads (admin: 1 conta do proprio tenant) | cron `google-ads-outcomes` (service_role: todas as contas) |
| google-ads-insights | tela Google Ads (admin: 1 conta do proprio tenant) | cron `google-ads-insights` (service_role: todas as contas) |
| google-ads-sync-deep | tela Google Ads (usuario: 1 conta do proprio tenant) | crons `google-ads-sync-deep-*` (service_role: todas as contas) |
| google-ads-sync | tela Google Ads (usuario: 1 conta do proprio tenant) | cron `google-ads-sync` (service_role: todas as contas) |
| email-campaign-send | `ConfirmSendDialog.tsx` | `schedule_email_campaigns()` Postgres fn (cron #34) |
| instagram-healthcheck | `InstagramChannelContext`, `useInstagramChannel` | cron monitoring (service_role) |
| instagram-publish-content | `useInstagramContent.ts` | `instagram-schedule-content` (service_role) |
| instagram-schedule-content | `useInstagramContent.ts` | cron (action=process) (service_role) |
| instagram-send-comment-reply | `useInstagramSocialCare.ts` | `flow-runner`, `webhook-worker` (service_role) |
| instagram-send-message | `useInstagramInbox.ts` | `flow-runner`, `experimental-trigger` (service_role) |
| instagram-send-private-reply | `useInstagramSocialCare.ts` | `flow-runner`, `webhook-worker` (service_role) |
| li-reconciliation-processor | `ClientsContent`, `ProductsContent` | cron (service_role) |
| li-sync | `InitialSyncProgress`, `ProductsContent`, `AddStoreConnectionDialog` | `li-job-processor` (service_role) |
| me-job-processor | `useMelhorEnvioAutoSync.ts` | cron (service_role) |
| nuvemshop-sync | `NuvemshopProductsContent` | `nuvemshop-job-processor` / cron (service_role) |
| rfm-calculator | `useRFMData.ts` | `trigger_rfm_calculations()` Postgres fn (cron #32) |

#### HYBRID (OAuth) — state-based fallback for OAuth callbacks

These have OAuth callback/exchange paths where the browser redirects back with NO JWT.
Authentication is via the `oauth_states` table (one-time use, 10-min TTL).

| Function | Frontend Caller | OAuth Path |
|----------|----------------|------------|
| bling-oauth | Settings UI (get_auth_url, disconnect) | `exchange` — state-based |
| melhor-envio | Settings UI (authorize, status, sync) | `redirect_callback` — state-based |

### §Trust Boundary: bling-oauth

```
┌─────────────────────────────────────────────────────────────┐
│ bling-oauth (verify_jwt = false)                            │
├──────────────────┬──────────────────────────────────────────┤
│ get_auth_url     │ AUTHENTICATED — JWT validated in-code    │
│ refresh          │ AUTHENTICATED — JWT validated in-code    │
│ disconnect       │ AUTHENTICATED — JWT validated in-code    │
│ get_connection   │ AUTHENTICATED — JWT validated in-code    │
├──────────────────┼──────────────────────────────────────────┤
│ exchange         │ STATE-BASED — oauth_states table lookup  │
│                  │ (one-time use, 10-min TTL, no JWT)       │
│                  │ tenant_id resolved from DB state record  │
└──────────────────┴──────────────────────────────────────────┘
```

### §Trust Boundary: melhor-envio

```
┌─────────────────────────────────────────────────────────────┐
│ melhor-envio (verify_jwt = false)                           │
├──────────────────┬──────────────────────────────────────────┤
│ authorize        │ AUTHENTICATED — requireUserAuth(req)     │
│ status           │ AUTHENTICATED — requireUserAuth(req)     │
│ refresh          │ AUTHENTICATED — requireUserAuth(req)     │
│ disconnect       │ AUTHENTICATED — requireUserAuth(req)     │
│ sync_shipments   │ AUTHENTICATED — requireUserAuth(req)     │
│ cancel_shipment  │ AUTHENTICATED — requireUserAuth(req)     │
│ ... (all others) │ AUTHENTICATED — requireUserAuth(req)     │
├──────────────────┼──────────────────────────────────────────┤
│ redirect_callback│ STATE-BASED — oauth_states table lookup  │
│                  │ (one-time use, 10-min TTL, no JWT)       │
│                  │ tenant_id resolved from DB state record  │
│                  │ Returns HTTP 302 redirect (not JSON)     │
└──────────────────┴──────────────────────────────────────────┘
```

## 🔧 INTERNAL (cron/worker — service_role or CRON_SECRET required)
Auth pattern: `requireInternalAuth(req)`
These are called by pg_cron or other edge functions, never directly by users.

| Function | Notes |
|----------|-------|
| ai-buffer-processor | Cron: process buffered AI messages |
| ai-chat | Called by bot-engine/webhook workers |
| birthday-processor | Cron: birthday automations |

| bot-engine | Called by whatsapp-webhook |
| bulk-status-update-li | Cron: update LI statuses |
| bulk-reply-scheduled | Cron (2 min): sends bulk-campaign auto-replies scheduled for the campaign window; resends stuck `sending` |
| push-dispatch | pg_net trigger on `push_outbox` + cron (1 min, only with pending queue): sends Web Push notifications (sale, attendance, test) to `push_subscriptions` (VAPID keys in functions.env) |
| cashback-reminder-processor | Cron: cashback reminders |
| ga4-order-sources | Cron (6 h): reads in GA4 the session source of each purchase (transactionId = LI order number) into `ga4_order_sources`; read-only on GA4, only the tenant that owns the property (GA4_TENANT_ID) |
| cashback-release | Cron (15 min): libera créditos de cashback vencidos e desativa cupons de pedidos cancelados/devolvidos |
| conversation-inactivity-processor | Cron: inactivity timeouts |
| flow-runner | Called only by `whatsapp-webhook` (service_role) via `_shared/wa-webhook-flow-handler.ts`; no frontend caller, no CORS |
| instagram-experimental-trigger | Internal testing |
| instagram-flow-runner | Called by trigger-dispatcher |
| instagram-outbox-dispatch | Cron: dispatch outbox messages |
| instagram-refresh-token | Cron: refresh expiring tokens |
| instagram-save-contact-data | Called by flow-runner (no frontend callers) |
| instagram-sync-insights | Cron: sync Instagram insights |
| instagram-track-cta-click | CTA click tracking from flow-runner |
| instagram-trigger-dispatcher | Called by webhook-worker |
| instagram-validate-collected-data | Called by flow-runner |
| instagram-webhook-worker | Called by webhook-ingest |
| li-cashback | Cron: cashback processing |
| abandonment-capture | Cron: captures store abandonments (10 min)
| abandonment-processor | Cron: sends recovery flow steps (1 min)
| domain-event-processor | Cron: delivers order events to consumers (1 min)
| email-ab-winner | Cron: picks the A/B winner and sends the rest
| li-marketing-jobs | Cron: newsletter sync, outbox, waitlist, group jobs
| li-job-processor | Cron: process LI sync jobs |
| message-queue-processor | Cron: process message queue |
| process-outbound-queue | Cron: dispatch outbound messages |
| chat-media-cleanup | Cron (daily 03:20 BRT): deletes chat-media `/out/` attachments older than 24 h that are in no message and no pending outbound_queue item |
| instagram-message-requests-poller | Cron: poll Instagram message requests (every 2 min) |
| nuvemshop-job-processor | Cron: Nuvemshop incremental sync |
| reactivation-processor | Cron: reactivation automations |
## 🌐 PUBLIC (webhook/callback — no JWT, validates via signature/secret/state)
Auth pattern: Signature verification (HMAC), token validation, or none (idempotent/safe).
These MUST validate incoming data via other means (webhook signature, state token, etc.)

| Function | Validation |
|----------|-----------|
| accept-team-invite | Validates invite token (SHA-256 hash) from DB |
| bling-webhooks | HMAC-SHA256 signature from Bling (Client Secret) |
| csat-submit | Unguessable `csat_token` stored in `conversations` |
| email-track-click | Token (`email_unsubscribe_tokens.id`); redirect URL validated (no open redirect) |
| email-track-open | Token (`email_unsubscribe_tokens.id`); returns a 1x1 pixel |
| email-unsubscribe | Token (`email_unsubscribe_tokens.id`) |
| instagram-data-deletion | Meta `signed_request` (HMAC-SHA256 with app secret) |
| instagram-deauthorize | Meta `signed_request` (HMAC-SHA256 with app secret) |
| instagram-oauth-callback | Validates oauth_state from DB; `frontend_url` checked against allowlist |
| instagram-webhook-ingest | HMAC-SHA256 signature from Meta (`x-hub-signature-256`) |
| li-webhook | Per-integration `webhook_token` (constant-time compare). **Note:** Loja Integrada webhooks cannot be registered with a merchant Personal Token (401) — only integrator credentials — so this path is currently unused; sync relies on polling |
| melhor-envio-webhook | Per-tenant token in URL: `?tenant=<id>&token=HMAC-SHA256(MELHOR_ENVIO_WEBHOOK_SECRET, tenant_id)`; only updates that tenant's shipments |
| nuvemshop-oauth-callback | Validates oauth_state from DB; `frontend_url` checked against allowlist |
| nuvemshop-webhook | HMAC-SHA256 in `x-linkedstore-hmac-sha256` (Nuvemshop Client Secret) |
| nuvemshop-webhook-lgpd | HMAC-SHA256 in `x-linkedstore-hmac-sha256`; invalid events are logged and **not processed** |
| presale-signup | Public form of `/vip/:slug` and `/cadastro/:slug`: rate limit 8 submissions/10 min per IP, honeypot field `website`, server-side validation; only writes to the page's own tenant (`presale_pages.is_active`) |
| r | Short link code looked up in `short_links`; only redirects to the stored URL (no open redirect); 600/min per IP; expired code falls back to the cart page |
| validate-team-invite | Validates invite token (read-only) |
| whatsapp-webhook | Per-instance token in the URL **path**: `/whatsapp-webhook/<HMAC-SHA256(WA_WEBHOOK_SECRET, instanceName)>` checked against `payload.instance` (Evolution does not send an `apikey` header). Registered by `evolution-api` (`handleStatus`, `reconfigure-webhook`) |

---

## Enforcement Rules

### 1. Every function MUST be classified here
Adding a new edge function without listing it in this file is a **blocking violation**.

### 2. Classification drives mandatory auth pattern
| Class | Required Guard | verify_jwt | Allowed Guards |
|-------|---------------|------------|----------------|
| AUTHENTICATED | `requireUserAuth(req)` | `false` | requireUserAuth, manual (getClaims) |
| HYBRID | `requireUserOrInternalAuth(req)` or multi-path | `false` | requireUserOrInternalAuth, requireUserAuth†, manual |
| INTERNAL | `requireInternalAuth(req)` | `false` | requireInternalAuth |
| PUBLIC | Signature/token validation (no JWT) | `false` | none, manual (signature check) |

> **All classes use `verify_jwt = false`** due to ES256 gateway incompatibility.
> See §ES256 Gateway Note above.

† HYBRID functions using `requireUserAuth` must have a documented state-based or
  callback path (see §Trust Boundary sections).

### 3. Semantic violations (blocking)
- **AUTHENTICATED** using `requireInternalAuth` or `requireUserOrInternalAuth` → reclassify
- **INTERNAL** using `requireUserAuth` or `requireUserOrInternalAuth` → reclassify
- **PUBLIC** using `requireInternalAuth` → reclassify as INTERNAL

### 4. Checklist for new functions
- [ ] Function classified in this file under the correct category
- [ ] Auth pattern imported and called at top of handler
- [ ] Test added to the corresponding test file
- [ ] All resource lookups include `.eq('tenant_id', ...)` (AUTHENTICATED/HYBRID only)
- [ ] `requireResource()` used for ID-based operations (AUTHENTICATED/HYBRID only)
- [ ] `verify_jwt` set correctly in `supabase/config.toml`

### 5. Running the test suite
```bash
cd supabase/functions && deno test tests/ --allow-net --allow-env --allow-read
```

### 6. Running the contract audit
```bash
deno run --allow-read scripts/audit-function-contracts.ts
```

### Rules for New Functions

1. **Default to AUTHENTICATED** unless there's a specific reason not to
2. **All resource lookups** in authenticated functions MUST include `.eq('tenant_id', authTenantId)`
3. **Use `requireResource()` from `resource-guard.ts`** for critical operations
4. **Never trust `tenant_id` from the request body** in authenticated functions — always use the resolved tenant
5. **Internal functions** can trust `tenant_id` from payload since the caller is already verified
6. **Public functions** must validate via signature, token, or state — never accept arbitrary data
7. **All new functions** use `verify_jwt = false` in config.toml (ES256 gateway incompatibility)
