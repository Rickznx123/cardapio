// Ponta a ponta do cache do cardápio público contra um servidor rodando (local ou VPS de teste).
// Mexe só na empresa de teste E2E_SLUG (com o login do dono dela, pela RLS) e desfaz tudo no fim.
//   E2E_URL=https://cardapio-teste... E2E_SLUG=teste-grande E2E_OUTRO_SLUG=teste E2E_EMAIL=... E2E_SENHA=... \
//   NEXT_PUBLIC_SUPABASE_URL=... NEXT_PUBLIC_SUPABASE_ANON_KEY=... npm run test:e2e
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";

const env = (n: string) => { const v = process.env[n]; if (!v) throw new Error(`Defina ${n}`); return v; };
const URL_BASE = env("E2E_URL").replace(/\/$/, ""), SLUG = env("E2E_SLUG"), OUTRO = env("E2E_OUTRO_SLUG");
const marca = `e2e${Date.now().toString(36)}`;

const jar = new Map<string, string>();
let db: SupabaseClient;
let empresaId = "";
type Item = { id: string; nome: string; preco: number; disponivel: boolean; categoria_id: string };
let item: Item, outroItem: Item;
let categoria: { id: string; nome: string };
let descricaoOriginal: string | null = null;

const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
const pagina = async (slug = SLUG) => {
  const r = await fetch(`${URL_BASE}/${slug}`, { headers: { "user-agent": "ascent-cardapio-e2e" } });
  assert.equal(r.status, 200, `GET /${slug}`);
  return { html: await r.text(), cache: r.headers.get("x-nextjs-cache") };
};
const revalidar = async (comSessao = true) =>
  (await fetch(`${URL_BASE}/api/cardapio/revalidar`, { method: "POST", headers: comSessao ? { cookie: cookie() } : {} })).status;
const ok = <T>(r: { data: T; error: { message: string } | null }): NonNullable<T> => {
  if (r.error) throw new Error(r.error.message);
  return r.data as NonNullable<T>;
};
// HIT = do cache; STALE = do cache, refazendo em segundo plano (passou de 60 s). Os dois não renderizam na hora.
const doCache = (c: string | null) => assert.match(c ?? "", /^(HIT|STALE)$/);
const preco = (n: number) => n.toFixed(2).replace(".", ",");

before(async () => {
  db = createServerClient(env("NEXT_PUBLIC_SUPABASE_URL"), env("NEXT_PUBLIC_SUPABASE_ANON_KEY"), {
    cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (l) => l.forEach((c) => jar.set(c.name, c.value)) },
  });
  const login = await db.auth.signInWithPassword({ email: env("E2E_EMAIL"), password: env("E2E_SENHA") });
  if (login.error) throw login.error;
  const emp = ok(await db.from("empresas").select("id, descricao").eq("slug", SLUG).single());
  empresaId = emp.id; descricaoOriginal = emp.descricao;
  const itens = ok(await db.from("itens").select("id, nome, preco, disponivel, categoria_id").eq("empresa_id", empresaId).eq("disponivel", true).order("ordem").limit(40)) as Item[];
  item = itens[0];
  outroItem = itens.find((i) => i.categoria_id !== item.categoria_id)!;
  categoria = ok(await db.from("categorias").select("id, nome").eq("id", outroItem.categoria_id).single());
  await pagina(); await pagina(); // aquece o cache
});

after(async () => {
  if (!empresaId) return;
  await db.from("itens").update({ nome: item.nome, preco: item.preco, disponivel: item.disponivel }).eq("id", item.id);
  await db.from("categorias").update({ ativo: true }).eq("id", categoria.id);
  await db.from("empresas").update({ descricao: descricaoOriginal }).eq("id", empresaId);
  await revalidar();
});

test("a 2ª visita sai do cache", async () => {
  doCache((await pagina()).cache);
});

test("revalidar sem sessão é recusado", async () => {
  assert.equal(await revalidar(false), 401);
});

test("webhook do banco com segredo errado é recusado", async () => {
  const r = await fetch(`${URL_BASE}/api/cardapio/revalidar?secret=errado`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ table: "itens", record: { empresa_id: "00000000-0000-0000-0000-000000000000" } }),
  });
  assert.equal(r.status, 401);
});

test("sem aviso, o cache segue servindo; com o aviso do painel, o preço novo aparece", async () => {
  const novo = 900 + (Date.now() % 99) + 0.37;
  ok(await db.from("itens").update({ preco: novo }).eq("id", item.id));
  assert.ok(!(await pagina()).html.includes(preco(novo)), "cache não deveria ter mudado sozinho na hora");
  assert.equal(await revalidar(), 200);
  assert.ok((await pagina()).html.includes(preco(novo)), "preço novo não apareceu");
});

test("nome do produto", async () => {
  ok(await db.from("itens").update({ nome: `Produto ${marca}` }).eq("id", item.id));
  await revalidar();
  assert.ok((await pagina()).html.includes(`Produto ${marca}`));
});

test("esgotado", async () => {
  const antes = ((await pagina()).html.match(/>Esgotado</g) ?? []).length;
  ok(await db.from("itens").update({ disponivel: false }).eq("id", item.id));
  await revalidar();
  assert.equal(((await pagina()).html.match(/>Esgotado</g) ?? []).length, antes + 1);
});

test("o servidor recusa item esgotado no pedido (nada é gravado)", async () => {
  const { error } = await db.rpc("criar_pedido_publico", {
    p_slug: SLUG, p_tipo: "retirada", p_itens: [{ item_id: item.id, quantidade: 1 }],
    p_cliente_nome: "E2E", p_cliente_telefone: "65999999999", p_forma_pagamento: "pix",
  });
  assert.match(error?.message ?? "", /esgotado/i);
  const { count } = await db.from("pedidos").select("id", { count: "exact", head: true }).eq("empresa_id", empresaId);
  assert.equal(count, 0);
});

test("categoria oculta some com os itens", async () => {
  assert.ok((await pagina()).html.includes(outroItem.nome));
  ok(await db.from("categorias").update({ ativo: false }).eq("id", categoria.id));
  await revalidar();
  assert.ok(!(await pagina()).html.includes(`>${outroItem.nome}<`));
});

test("configuração da loja (descrição)", async () => {
  ok(await db.from("empresas").update({ descricao: `Descrição ${marca}` }).eq("id", empresaId));
  await revalidar();
  assert.ok((await pagina()).html.includes(`Descrição ${marca}`));
});

test("cache isolado: a outra loja não recebe os dados nem é descartada", async () => {
  await pagina(OUTRO);
  const outro = await pagina(OUTRO);
  doCache(outro.cache);
  assert.ok(!outro.html.includes(marca));
  await revalidar();
  doCache((await pagina(OUTRO)).cache);
});
