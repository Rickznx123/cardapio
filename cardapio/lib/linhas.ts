// Linhas do carrinho (cardápio público e garçom): o mesmo item pode ter várias linhas com observações diferentes.
export type LinhaCarrinho = {
  id: string; item_id: string; quantidade: number; observacao: string; ponto_carne?: string | null;
  adicionais?: string[]; // ids de AdicionalPublico, ordenados
};

const chaveAdicionais = (ids: string[] | undefined) => [...(ids ?? [])].sort().join(",");

// Preço unitário da linha para a tela (o banco recalcula): item + adicionais escolhidos.
export const precoLinha = (precoItem: number, linha: Pick<LinhaCarrinho, "adicionais">, precoAdicional: (id: string) => number) =>
  precoItem + (linha.adicionais ?? []).reduce((s, id) => s + precoAdicional(id), 0);

// crypto.randomUUID não existe fora de HTTPS (ex.: testar no celular via IP da rede).
const novoId = () => Date.now().toString(36) + Math.random().toString(36).slice(2);

// Toque em "Adicionar": soma na linha sem observação do item, ou cria uma.
export const adicionar = (linhas: LinhaCarrinho[], item_id: string) => adicionarCom(linhas, item_id, 1, "", null);

// Bottom sheet: soma na linha com a mesma observação, ou cria uma.
export function adicionarCom(
  linhas: LinhaCarrinho[], item_id: string, quantidade: number, observacao: string, ponto_carne: string | null = null,
  adicionais: string[] = [],
): LinhaCarrinho[] {
  const obs = observacao.trim();
  const chave = chaveAdicionais(adicionais);
  const igual = linhas.find((l) =>
    l.item_id === item_id && l.observacao.trim() === obs && (l.ponto_carne ?? null) === ponto_carne
    && chaveAdicionais(l.adicionais) === chave,
  );
  return igual
    ? mudarQtd(linhas, igual.id, quantidade)
    : [...linhas, { id: novoId(), item_id, quantidade, observacao: obs, ponto_carne, adicionais: [...adicionais].sort() }];
}

// "+ adicionar com outra observação": sempre uma linha nova.
export const novaLinha = (linhas: LinhaCarrinho[], item_id: string): LinhaCarrinho[] => [
  ...linhas,
  { id: novoId(), item_id, quantidade: 1, observacao: "", ponto_carne: null },
];

export const novaLinhaComPonto = (linhas: LinhaCarrinho[], linha: LinhaCarrinho): LinhaCarrinho[] => [
  ...linhas,
  { id: novoId(), item_id: linha.item_id, quantidade: 1, observacao: "", ponto_carne: linha.ponto_carne ?? null, adicionais: linha.adicionais ?? [] },
];

export const mudarQtd = (linhas: LinhaCarrinho[], id: string, delta: number) =>
  linhas.map((l) => (l.id === id ? { ...l, quantidade: l.quantidade + delta } : l)).filter((l) => l.quantidade > 0);

export const mudarObs = (linhas: LinhaCarrinho[], id: string, observacao: string) =>
  linhas.map((l) => (l.id === id ? { ...l, observacao } : l));

// Formato do p_itens das RPCs de pedido.
export const paraRpc = (linhas: LinhaCarrinho[]) =>
  linhas.map((l) => ({
    item_id: l.item_id, quantidade: l.quantidade, observacao: l.observacao.trim(), ponto_carne: l.ponto_carne ?? null,
    adicionais: l.adicionais ?? [],
  }));
