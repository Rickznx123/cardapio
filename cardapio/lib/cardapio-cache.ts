// Cache do cardápio público (app/[slug]/page.tsx): uma entrada por loja, com etiqueta por empresa e por slug.
// Quem muda o cardápio pelo painel avisa POST /api/cardapio/revalidar; o resto (estoque baixado por pedido,
// cupom esgotado, fim do teste) vence sozinho em 60 s, e o navegador confere horário e disponibilidade ao abrir.

export const tagEmpresa = (id: string) => `cardapio:${id}`;
export const tagSlug = (slug: string) => `cardapio:slug:${slug}`;

// Tabelas e RPCs cuja escrita muda o que o cardápio público mostra (inclui baixa/devolução de estoque).
const TABELAS = new Set(["empresas", "categorias", "itens", "bairros", "cupons", "estoque_itens", "grupos_adicionais", "adicionais"]);
const RPCS = new Set([
  "reordenar", "configurar_estoque_item", "registrar_movimentacao_estoque", "alternar_loja",
  "aceitar_pedido", "aceitar_pedidos_expirados", "recusar_pedido", "cancelar_pedido",
  "criar_pedido_balcao", "criar_pedido_mesa",
]);

export function mudaCardapio(metodo: string, url: string): boolean {
  if (/^(GET|HEAD)$/i.test(metodo)) return false;
  let caminho: string;
  try { caminho = new URL(url).pathname; } catch { return false; }
  const m = caminho.match(/\/rest\/v1\/(rpc\/)?([a-z_]+)\/?$/);
  return !!m && (m[1] ? RPCS.has(m[2]) : TABELAS.has(m[2]));
}
