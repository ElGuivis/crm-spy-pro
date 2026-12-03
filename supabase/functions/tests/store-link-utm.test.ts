import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { storeHost, tagStoreLinks } from "../_shared/store-link-utm.ts";

const H = ["usechronic.com.br"];
const tag = (t: string, campaign = "crm-aniversario") => tagStoreLinks(t, H, { campaign });
const Q = "utm_source=whatsapp&utm_medium=crm&utm_campaign=";

Deno.test("storeHost tira www e aceita endereço sem https", () => {
  assertEquals(storeHost("https://www.usechronic.com.br"), "usechronic.com.br");
  assertEquals(storeHost("www.usechronic.com.br/"), "usechronic.com.br");
  assertEquals(storeHost(""), null);
  assertEquals(storeHost(null), null);
});

Deno.test("link com https no fim da mensagem (modelo de aniversário)", () => {
  assertEquals(tag("Vale por 15 dias!\n👉 https://www.usechronic.com.br/"), `Vale por 15 dias!\n👉 https://www.usechronic.com.br/?${Q}crm-aniversario`);
});

Deno.test("link sem https (modelo de reativação) vira https com etiqueta", () => {
  assertEquals(
    tag("👉 www.usechronic.com.br\n\n_Não quer mais receber? Responde SAIR._", "crm-reativacao"),
    `👉 https://www.usechronic.com.br/?${Q}crm-reativacao\n\n_Não quer mais receber? Responde SAIR._`,
  );
});

Deno.test("pontuação e negrito colados no link ficam fora dele", () => {
  assertEquals(tag("Acesse *usechronic.com.br*."), `Acesse *https://usechronic.com.br/?${Q}crm-aniversario*.`);
  assertEquals(tag("(www.usechronic.com.br/camisetas)"), `(https://www.usechronic.com.br/camisetas?${Q}crm-aniversario)`);
});

Deno.test("link de produto mantém os parâmetros que já tinha", () => {
  assertEquals(tag("https://www.usechronic.com.br/produto-x?cor=preta"), `https://www.usechronic.com.br/produto-x?cor=preta&${Q}crm-aniversario`);
});

Deno.test("link que já tem utm_campaign não muda", () => {
  const t = "https://www.usechronic.com.br/?utm_campaign=minha-campanha e https://www.usechronic.com.br/?utm_source=whatsapp&utm_medium=crm&utm_campaign=crm-cashback";
  assertEquals(tag(t), t);
});

Deno.test("e-mail, link curto, outro domínio e domínio parecido não mudam", () => {
  const t = "Fale com contato@usechronic.com.br, carrinho https://r.usechronic.com.br/abc1234, rastreio https://melhorrastreio.com.br/x, falso usechronic.com.br.golpe.com e meusechronic.com.br";
  assertEquals(tag(t), t);
});

Deno.test("vários links no mesmo texto", () => {
  assertEquals(
    tag("A: https://www.usechronic.com.br/ B: www.usechronic.com.br/bones"),
    `A: https://www.usechronic.com.br/?${Q}crm-aniversario B: https://www.usechronic.com.br/bones?${Q}crm-aniversario`,
  );
});

Deno.test("sem loja configurada ou sem campanha, devolve igual", () => {
  assertEquals(tagStoreLinks("https://www.usechronic.com.br/", [], { campaign: "x" }), "https://www.usechronic.com.br/");
  assertEquals(tagStoreLinks("https://www.usechronic.com.br/", H, { campaign: "" }), "https://www.usechronic.com.br/");
});

Deno.test("origem e meio podem ser outros (e-mail)", () => {
  assertEquals(
    tagStoreLinks("https://www.usechronic.com.br/", H, { campaign: "crm-aniversario", source: "email", medium: "crm" }),
    "https://www.usechronic.com.br/?utm_source=email&utm_medium=crm&utm_campaign=crm-aniversario",
  );
});
