-- Catalogo WhatsApp (Loja Integrada): auditoria de 16/12/2026.
--  1. Produto REMOVIDO na loja (raw_json.removido = true, lixeira) saia como "fora do site" com o estoque que ficou
--     parado: na Use Chronic eram 220 produtos (156 com grade, 369 pecas; 64 simples) no "Incluir fora do site" e
--     4 na Outback. Agora nunca entram (nem as variacoes deles). Bloqueado na loja = fora do site.
--  2. Variacao sem o produto pai na tabela (a sincronizacao de produtos novos pega so os 50 mais novos por rodada;
--     quando a loja cria mais de 50 de uma vez, os pais ficam de fora): saia UM produto por tamanho, com
--     "Tamanho:GG;Cor:Preto" no nome e sem grade. Na Use Chronic eram 38 linhas de 10 camisetas Streetwear (14/12),
--     na Outback 2 da Blunt Premium Homer. Agora vira um produto por pai, com as variacoes e o nome sem o sufixo.
--  3. Nova coluna brand: a LI guarda so o id da marca ("/api/v1/marca/21411653"); o nome vem do Bling da mesma
--     conta pelo SKU (Outback: Chronic, Blunt, One Basiq, Hocks). Sem Bling na conta = NULL (o front deduz do nome).
--  4. raw_json lido uma vez por linha (jsonb_to_record) em vez de um ->> por campo.
-- Mudou o tipo de retorno (coluna nova): DROP + CREATE e GRANT de novo. Depois de aplicar: regenerar types.ts.
DROP FUNCTION IF EXISTS public.get_catalog_products(uuid);
CREATE FUNCTION public.get_catalog_products(p_integration_id uuid)
RETURNS TABLE (
  id uuid,
  name text,
  price numeric,
  stock numeric,
  on_site boolean,
  sku text,
  images text[],
  created_at timestamp,
  variants jsonb,
  brand text
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO 'public'
AS $$
  WITH base AS (
    -- cada ->> descomprimia o JSON inteiro de novo (~120 ms por campo nas 7,4 mil linhas da Use Chronic)
    SELECT p.id, p.name, p.sku, p.image_url, p.active, p.loja_integrada_product_id, p.tenant_id,
           COALESCE(r.tipo, 'normal') AS tipo,
           substring(r.pai FROM '(\d+)$')::bigint AS pai_id,
           COALESCE(r.removido, false) AS removed,
           p.active AND NOT COALESCE(r.bloqueado, false) AS on_site,
           COALESCE(NULLIF(p.promotional_price, 0), p.price) AS eff_price,
           GREATEST(COALESCE(r.estoque_quantidade, p.stock, 0), 0) AS qty,
           NULLIF(r.data_criacao, '')::timestamp AS created_at,
           NULLIF(r.marca, '') AS brand_ref,
           r.variacoes, r.imagens, r.imagem_principal
      FROM public.li_products p
      LEFT JOIN LATERAL jsonb_to_record(p.raw_json) AS r(
             tipo text, pai text, removido boolean, bloqueado boolean, estoque_quantidade numeric,
             data_criacao text, marca text, variacoes jsonb, imagens jsonb, imagem_principal jsonb) ON true
     WHERE p.integration_id = p_integration_id
  ),
  kid_rows AS (
    SELECT k.id, k.loja_integrada_product_id AS lid, k.pai_id, k.name, k.qty, k.eff_price, k.created_at, a.attrs, a.cut
      FROM base k
      LEFT JOIN LATERAL (
        SELECT jsonb_object_agg(g.grade_name, g.name) AS attrs,
               -- onde comeca o sufixo " Tamanho:M;Cor:Preto" no nome (da nome ao grupo de variacoes sem pai)
               min(NULLIF(strpos(k.name, ' ' || g.grade_name || ':'), 0)) AS cut
          FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(k.variacoes) = 'array' THEN k.variacoes ELSE '[]'::jsonb END) v
          JOIN public.li_grade_variations g
            ON g.integration_id = p_integration_id
           AND g.variation_id = substring(v FROM '(\d+)$')::bigint
      ) a ON true
     WHERE k.tipo = 'atributo_opcao' AND k.active AND NOT k.removed AND k.qty > 0
  ),
  kids AS (
    SELECT pai_id,
           jsonb_agg(jsonb_build_object('name', name, 'attrs', COALESCE(attrs, '{}'::jsonb), 'stock', qty, 'price', eff_price) ORDER BY name) AS variants,
           sum(qty) AS stock,
           min(eff_price) AS min_price
      FROM kid_rows
     GROUP BY pai_id
  ),
  pics AS (
    -- igual a liImageList do front: principal (original pelo caminho) e as demais na ordem da loja, sem repetir, ate 10
    SELECT b.id,
           (SELECT array_agg(u ORDER BY ord) FROM (
              SELECT DISTINCT ON (u) u, ord FROM (
                SELECT 0 AS ord,
                       CASE WHEN b.imagem_principal->>'caminho' IS NOT NULL
                            THEN 'https://cdn.awsli.com.br/' || (b.imagem_principal->>'caminho')
                            ELSE regexp_replace(COALESCE(b.imagem_principal->>'grande', b.image_url), '^(https?://cdn\.awsli\.com\.br)/\d+x\d+/', '\1/', 'i')
                       END AS u
                UNION ALL
                SELECT 1 + COALESCE((im->>'posicao')::int, 0),
                       CASE WHEN im->>'caminho' IS NOT NULL THEN 'https://cdn.awsli.com.br/' || (im->>'caminho')
                            ELSE regexp_replace(im->>'grande', '^(https?://cdn\.awsli\.com\.br)/\d+x\d+/', '\1/', 'i') END
                  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(b.imagens) = 'array' THEN b.imagens ELSE '[]'::jsonb END) im
              ) x WHERE u IS NOT NULL ORDER BY u, ord
            ) y) AS images
      FROM base b
     WHERE NOT b.removed AND (b.tipo <> 'atributo_opcao' OR (b.active AND b.qty > 0))
  ),
  brands AS (
    SELECT b.brand_ref, mode() WITHIN GROUP (ORDER BY btrim(bp.marca)) AS brand
      FROM base b
      JOIN public.bling_products bp ON bp.codigo = b.sku AND bp.tenant_id = b.tenant_id
     WHERE b.brand_ref IS NOT NULL AND b.sku <> '' AND btrim(COALESCE(bp.marca, '')) <> ''
     GROUP BY b.brand_ref
  ),
  parents AS (
    SELECT b.id, b.name, COALESCE(b.eff_price, k.min_price) AS price,
           CASE WHEN b.tipo = 'atributo' THEN COALESCE(k.stock, 0) ELSE b.qty END AS stock,
           b.on_site, b.sku, pc.images[1:10] AS images, b.created_at,
           COALESCE(k.variants, '[]'::jsonb) AS variants, br.brand
      FROM base b
      LEFT JOIN kids k ON b.tipo = 'atributo' AND k.pai_id = b.loja_integrada_product_id
      LEFT JOIN pics pc ON pc.id = b.id
      LEFT JOIN brands br ON br.brand_ref = b.brand_ref
     WHERE b.tipo <> 'atributo_opcao' AND NOT b.removed
       AND (b.active OR (b.tipo = 'atributo' AND k.stock > 0) OR (b.tipo <> 'atributo' AND b.qty > 0))
  ),
  orphan_kids AS (
    -- pai ausente da tabela (removido conta como presente: as variacoes dele nao voltam como produto solto)
    SELECT k.*, COALESCE(k.pai_id, -k.lid) AS grp,
           btrim(CASE WHEN k.cut > 1 THEN left(k.name, k.cut - 1) ELSE regexp_replace(k.name, '\s+\S+:.*$', '') END) AS base_name
      FROM kid_rows k
     WHERE NOT EXISTS (SELECT 1 FROM base p WHERE p.tipo <> 'atributo_opcao' AND p.loja_integrada_product_id = k.pai_id)
  ),
  orphans AS (
    SELECT g.id, g.name, g.price, g.stock, true AS on_site, NULL::text AS sku, img.images, g.created_at, g.variants,
           NULL::text AS brand
      FROM (
        SELECT o.grp,
               (array_agg(o.id ORDER BY o.lid))[1] AS id,
               (array_agg(o.base_name ORDER BY o.lid))[1] AS name,
               min(o.eff_price) AS price, sum(o.qty) AS stock, min(o.created_at) AS created_at,
               jsonb_agg(jsonb_build_object('name', o.name, 'attrs', COALESCE(o.attrs, '{}'::jsonb), 'stock', o.qty, 'price', o.eff_price) ORDER BY o.name) AS variants
          FROM orphan_kids o
         GROUP BY o.grp
      ) g
      LEFT JOIN LATERAL (
        SELECT pc.images[1:10] AS images
          FROM orphan_kids o JOIN pics pc ON pc.id = o.id
         WHERE o.grp = g.grp AND cardinality(pc.images) > 0
         ORDER BY o.lid LIMIT 1
      ) img ON true
  )
  SELECT * FROM parents
  UNION ALL
  SELECT * FROM orphans;
$$;

REVOKE EXECUTE ON FUNCTION public.get_catalog_products(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_catalog_products(uuid) TO authenticated, service_role;
