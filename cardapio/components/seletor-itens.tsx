"use client";

import { useEffect, useState } from "react";
import { ChevronDown, Plus, Search } from "lucide-react";
import { EscolhaAdicionais } from "@/components/adicionais";
import { LinhaEditor } from "@/components/linha";
import { toast } from "@/components/toast";
import { adicionarCom, type LinhaCarrinho, mudarAdicionais, precoLinha } from "@/lib/linhas";
import { createClient } from "@/lib/supabase/client";
import { type AdicionalPublico, brl, type CategoriaPublica, type ItemPublico } from "@/lib/tipos";

const supabase = createClient();
const normalizar = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// Categorias ativas, itens e adicionais disponíveis da empresa (leitura pública).
export function useCardapio(empresaId: string) {
  const [dados, setDados] = useState<{ categorias: CategoriaPublica[]; itens: ItemPublico[]; adicionais: AdicionalPublico[] } | null>(null);
  useEffect(() => {
    Promise.all([
      supabase.from("categorias").select("id, nome").eq("empresa_id", empresaId).eq("ativo", true).order("ordem"),
      supabase.from("itens").select("id, categoria_id, nome, descricao, preco, foto_url, disponivel, ponto_carne_ativo, ponto_carne_opcoes, ponto_carne_obrigatorio, grupo_adicional_id")
        .eq("empresa_id", empresaId).eq("disponivel", true).order("ordem"),
      supabase.from("adicionais").select("id, grupo_id, nome, preco").eq("empresa_id", empresaId).eq("disponivel", true)
        .order("ordem").order("nome"),
    ]).then(([c, i, a]) => {
      const erro = c.error ?? i.error ?? a.error;
      if (erro) return toast.erro(erro.message);
      setDados({ categorias: c.data!, itens: i.data as ItemPublico[], adicionais: (a.data ?? []) as AdicionalPublico[] });
    });
  }, [empresaId]);
  return dados;
}

// Seleção rápida (garçom e "Novo pedido" do painel): busca, categorias, + grande e linhas com observação.
export function SeletorItens({ categorias, itens, adicionais = [], linhas, setLinhas, topo = "top-0" }: {
  categorias: CategoriaPublica[]; itens: ItemPublico[]; adicionais?: AdicionalPublico[];
  linhas: LinhaCarrinho[]; setLinhas: (l: LinhaCarrinho[]) => void; topo?: string;
}) {
  const [categoria, setCategoria] = useState<string | null>(categorias[0]?.id ?? null);
  const [busca, setBusca] = useState("");
  const [pontos, setPontos] = useState<Record<string, string>>({});
  const [aberta, setAberta] = useState<string | null>(null); // linha com a lista de adicionais aberta
  const precoAdicional = (id: string) => adicionais.find((a) => a.id === id)?.preco ?? 0;
  const nomesAdicionais = (ids: string[] | undefined) =>
    (ids ?? []).map((id) => adicionais.find((a) => a.id === id)?.nome).filter(Boolean).join(", ");
  const termo = normalizar(busca.trim());
  const visiveis = termo
    ? itens.filter((i) => normalizar(i.nome).includes(termo))
    : itens.filter((i) => i.categoria_id === categoria);

  return (
    <div>
      <div className={`sticky ${topo} z-10 space-y-2 border-b border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-900`}>
        <label className="relative block">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-neutral-400" />
          <input type="search" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar item"
            aria-label="Buscar item"
            className="h-12 w-full rounded-xl border border-neutral-300 bg-transparent pr-3 pl-10 text-base dark:border-neutral-700" />
        </label>
        {!termo && (
          <nav className="flex gap-2 overflow-x-auto [scrollbar-width:none]">
            {categorias.map((c) => (
              <button key={c.id} type="button" onClick={() => setCategoria(c.id)} aria-pressed={c.id === categoria}
                className={`h-10 shrink-0 rounded-full px-4 text-sm font-medium ${
                  c.id === categoria ? "bg-(--cor) text-(--cor-texto)" : "bg-neutral-100 dark:bg-neutral-800"}`}>
                {c.nome}
              </button>
            ))}
          </nav>
        )}
      </div>

      <ul className="divide-y divide-neutral-200 px-3 dark:divide-neutral-800">
        {visiveis.map((i) => {
          const doItem = linhas.filter((l) => l.item_id === i.id);
          const n = doItem.reduce((s, l) => s + l.quantidade, 0);
          const opcoesPonto = i.ponto_carne_opcoes ?? [];
          const pontoEscolhido = pontos[i.id] ?? "";
          const opcoesExtras = i.grupo_adicional_id ? adicionais.filter((a) => a.grupo_id === i.grupo_adicional_id) : [];
          const adicionarItem = () => {
            const novas = adicionarCom(linhas, i.id, 1, "", pontoEscolhido || null);
            setLinhas(novas);
            const nova = novas.find((l) => !linhas.some((x) => x.id === l.id));
            if (nova) setAberta(nova.id); // acabou de entrar: já mostra os adicionais dela
          };
          return (
            <li key={i.id} className="py-1">
              <button type="button" onClick={adicionarItem}
                disabled={Boolean(i.ponto_carne_ativo && i.ponto_carne_obrigatorio && !pontoEscolhido)}
                className="flex min-h-16 w-full items-center gap-3 py-2 text-left active:bg-neutral-100 dark:active:bg-neutral-800">
                <span className="min-w-0 flex-1">
                  <span className="block text-lg font-medium">{i.nome}</span>
                  <span className="block text-neutral-500 dark:text-neutral-400">{brl(i.preco)}</span>
                </span>
                {n > 0 && <span className="rounded-full bg-(--cor)/15 px-2.5 py-0.5 font-bold">{n}</span>}
                <span aria-hidden className="flex size-12 items-center justify-center rounded-full bg-(--cor) text-(--cor-texto)">
                  <Plus className="size-6" />
                </span>
              </button>
              {i.ponto_carne_ativo && (
                <label className="mb-2 block">
                  <span className="sr-only">Ponto da carne para {i.nome}</span>
                  <select value={pontoEscolhido} onChange={(e) => setPontos((p) => ({ ...p, [i.id]: e.target.value }))}
                    className="h-10 w-full rounded-lg border border-neutral-300 bg-transparent px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900">
                    <option value="">{i.ponto_carne_obrigatorio ? "Selecione o ponto da carne" : "Sem preferência de ponto"}</option>
                    {opcoesPonto.map((opcao) => <option key={opcao} value={opcao}>{opcao}</option>)}
                  </select>
                </label>
              )}
              {doItem.map((l) => (
                <div key={l.id} className="mb-2 ml-2 border-l-4 border-(--cor)/30 pl-3">
                  <LinhaEditor linha={l} linhas={linhas} setLinhas={setLinhas} preco={precoLinha(i.preco, l, precoAdicional)}
                    extras={nomesAdicionais(l.adicionais)}>
                    {opcoesExtras.length > 0 && (
                      <>
                        <button type="button" aria-expanded={aberta === l.id} onClick={() => setAberta(aberta === l.id ? null : l.id)}
                          className="flex h-11 w-full items-center gap-2 rounded-xl bg-neutral-100 px-3 text-left text-sm font-semibold dark:bg-neutral-800">
                          <span className="flex-1">Adicionais{l.adicionais?.length ? ` (${l.adicionais.length})` : ""}</span>
                          <ChevronDown className={`size-5 transition-transform ${aberta === l.id ? "rotate-180" : ""}`} />
                        </button>
                        {aberta === l.id && (
                          <EscolhaAdicionais compacto opcoes={opcoesExtras} valor={l.adicionais ?? []}
                            mudar={(ids) => setLinhas(mudarAdicionais(linhas, l.id, ids))} />
                        )}
                      </>
                    )}
                  </LinhaEditor>
                </div>
              ))}
            </li>
          );
        })}
        {termo && !visiveis.length && <li className="py-6 text-center text-neutral-500">Nenhum item com &quot;{busca}&quot;.</li>}
        {!termo && !visiveis.length && <li className="py-6 text-center text-neutral-500">Nenhum item disponível.</li>}
      </ul>
    </div>
  );
}
