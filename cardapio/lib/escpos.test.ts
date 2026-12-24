import assert from "node:assert/strict";
import { test } from "node:test";
import { cupomFechamento, cupomPedido, type PedidoBalcao, preConta } from "./cupom.ts";
import { escpos } from "./escpos.ts";

const pedido: PedidoBalcao = {
  id: "p", numero: 42, tipo: "entrega", status: "preparo", aceite_pendente: false,
  cliente_nome: "João <b>", cliente_telefone: "66999990000", endereco: "Rua das Flores, 100", bairro_nome: "Centro",
  taxa_entrega: 5, subtotal: 30, total: 32, observacao: "Sem talher", impresso_em: null, aceito_em: null,
  created_at: "2026-10-13T12:00:00.000Z", comanda_id: null, cancelamento_motivo: null,
  forma_pagamento: "dinheiro", troco_para: 50, pago: true, pago_em: null, desconto: 3, cupom_id: null, cupons: { codigo: "VOLTEI" },
  origem: "web",
  pedido_itens: [{ nome: "X-Burger com bacon e cheddar duplo especial da casa", preco: 30, quantidade: 1, observacao: "sem cebola",
    ponto_carne: "Ao ponto", adicionais: [{ nome: "Ovo", preco: 2 }] }],
  comandas: null, membros: null,
};
// Linhas de texto, sem os comandos (ESC/GS + parâmetros).
const linhas = (b: Uint8Array) =>
  Buffer.from(b).toString("latin1").replace(/\x1b[@]|\x1b[aEd][\s\S]|\x1d![\s\S]|\x1dV[\s\S]{2}/g, "").split("\n");

test("cupom vira texto em colunas, sem HTML nem acento, com valores alinhados à direita", () => {
  for (const [largura, cols] of [[80, 48], [58, 32]] as const) {
    const l = linhas(escpos(cupomPedido("Lanchonete São João", pedido), largura));
    assert.ok(l.includes("Lanchonete Sao Joao"));
    assert.ok(l.includes("Cliente: Joao <b>"), "entidade decodificada e acento tirado");
    assert.ok(l.every((x) => x.length <= cols), `nenhuma linha passa de ${cols}`);
    const total = l.find((x) => x.startsWith("TOTAL"))!;
    assert.equal(total.length, cols);
    assert.ok(total.endsWith("R$ 32,00"));
    assert.ok(l.some((x) => x.startsWith("  > sem cebola")), "observação recuada");
    assert.ok(l.some((x) => x.startsWith("  PONTO: Ao ponto")));
    assert.ok(l.includes("PAGO") && l.includes("PEDIDO #42"));
    assert.ok(l.join("").indexOf("<div") < 0 && l.join("").indexOf("&amp;") < 0);
  }
});

test("pré-conta e fechamento de caixa também convertem", () => {
  assert.ok(linhas(escpos(preConta("Loja", 3, [pedido]), 58)).includes("MESA 3"));
  const r = {
    caixa: { id: "c", status: "fechado", aberto_em: pedido.created_at, fechado_em: pedido.created_at, valor_inicial: 100,
      valores_informados: { dinheiro: 150 }, observacao: null },
    aberto_por_nome: "Ana", fechado_por_nome: "Ana", entradas: {}, qtd_pedidos: 1, total_vendas: 32, sangrias: 0, suprimentos: 0,
    esperado: { dinheiro: 132, pix: 0, credito: 0, debito: 0 }, movimentos: [],
  } as unknown as Parameters<typeof cupomFechamento>[1];
  const l = linhas(escpos(cupomFechamento("Loja", r), 80));
  assert.ok(l.includes("ESPERADO x CONTADO"));
  assert.ok(l.some((x) => x.startsWith("Diferenca") && x.endsWith("R$ 18,00")));
});
