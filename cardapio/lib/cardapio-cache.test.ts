import assert from "node:assert/strict";
import test from "node:test";
import { mudaCardapio, tagEmpresa, tagSlug } from "./cardapio-cache.ts";

const REST = "https://x.supabase.co/rest/v1";

test("escritas nas tabelas do cardápio descartam o cache", () => {
  for (const t of ["itens", "categorias", "empresas", "bairros", "cupons", "estoque_itens"]) {
    assert.equal(mudaCardapio("PATCH", `${REST}/${t}?id=eq.1`), true, t);
    assert.equal(mudaCardapio("POST", `${REST}/${t}`), true, t);
    assert.equal(mudaCardapio("DELETE", `${REST}/${t}?id=eq.1`), true, t);
  }
});

test("RPCs que mexem em ordem ou estoque descartam o cache", () => {
  for (const r of ["reordenar", "configurar_estoque_item", "registrar_movimentacao_estoque", "aceitar_pedido", "cancelar_pedido", "criar_pedido_mesa"]) {
    assert.equal(mudaCardapio("POST", `${REST}/rpc/${r}`), true, r);
  }
});

test("leituras e escritas que não aparecem no cardápio não descartam", () => {
  assert.equal(mudaCardapio("GET", `${REST}/itens?select=*`), false);
  assert.equal(mudaCardapio("HEAD", `${REST}/itens`), false);
  assert.equal(mudaCardapio("PATCH", `${REST}/pedidos?id=eq.1`), false);
  assert.equal(mudaCardapio("POST", `${REST}/rpc/status_loja`), false);
  assert.equal(mudaCardapio("POST", `${REST}/rpc/criar_pedido_publico`), false); // visitante anônimo
  assert.equal(mudaCardapio("POST", "https://x.supabase.co/storage/v1/object/fotos/a.webp"), false);
  assert.equal(mudaCardapio("POST", "não é url"), false);
});

test("etiquetas separadas por loja", () => {
  assert.notEqual(tagEmpresa("a"), tagEmpresa("b"));
  assert.notEqual(tagSlug("a"), tagEmpresa("a"));
});
