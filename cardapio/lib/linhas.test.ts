import assert from "node:assert/strict";
import test from "node:test";
import { adicionarCom, mudarAdicionais, paraRpc, precoLinha, type LinhaCarrinho } from "./linhas.ts";

const linha = (id: string, ponto_carne: string | null): LinhaCarrinho => ({
  id, item_id: "burger", quantidade: 1, observacao: "", ponto_carne,
});

test("itens iguais com pontos diferentes permanecem em linhas separadas", () => {
  const linhas = [linha("a", "Mal passado")];
  const resultado = adicionarCom(linhas, "burger", 1, "", "Bem passado");

  assert.equal(resultado.length, 2);
  assert.deepEqual(resultado.map((l) => l.ponto_carne), ["Mal passado", "Bem passado"]);
});

test("mesma escolha e observação soma na linha existente", () => {
  const linhas = [linha("a", "Ao ponto")];
  const resultado = adicionarCom(linhas, "burger", 2, "", "Ao ponto");

  assert.equal(resultado.length, 1);
  assert.equal(resultado[0].quantidade, 3);
});

test("RPC recebe o ponto escolhido e mantém linhas antigas sem escolha compatíveis", () => {
  const linhas = [linha("a", "Ao ponto"), { ...linha("b", null), ponto_carne: undefined }];

  assert.deepEqual(paraRpc(linhas).map((l) => l.ponto_carne), ["Ao ponto", null]);
});

test("adicionais diferentes viram linhas separadas; a mesma escolha em outra ordem soma", () => {
  let linhas = adicionarCom([], "porcao", 1, "", null, ["bacon", "queijo"]);
  linhas = adicionarCom(linhas, "porcao", 1, "", null, ["queijo", "bacon"]);
  linhas = adicionarCom(linhas, "porcao", 1, "", null, ["bacon"]);

  assert.equal(linhas.length, 2);
  assert.equal(linhas[0].quantidade, 2);
  assert.deepEqual(paraRpc(linhas).map((l) => l.adicionais), [["bacon", "queijo"], ["bacon"]]);
});

test("mudar adicionais altera só a linha escolhida", () => {
  const linhas = [linha("a", null), linha("b", null)];
  const r = mudarAdicionais(linhas, "b", ["queijo", "bacon"]);
  assert.equal(r[0], linhas[0]);
  assert.deepEqual(r[1].adicionais, ["bacon", "queijo"]);
});

test("preço da linha soma os adicionais; linha antiga sem adicionais vale o preço do item", () => {
  const precos: Record<string, number> = { bacon: 6, queijo: 6 };
  assert.equal(precoLinha(30, { adicionais: ["bacon", "queijo"] }, (id) => precos[id] ?? 0), 42);
  assert.equal(precoLinha(30, {}, () => 99), 30);
});
