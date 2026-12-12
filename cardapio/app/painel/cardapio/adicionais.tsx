"use client";

import { Plus, Trash2 } from "lucide-react";
import { Modal } from "@/components/modal";
import { toast } from "@/components/toast";
import { createClient } from "@/lib/supabase/client";
import { type Adicional, type GrupoAdicionais, lerPreco, mostrarPreco } from "./tipos";

const supabase = createClient();
const campo = "h-10 rounded-lg border border-neutral-300 bg-transparent px-2 focus:border-rose-500 focus:outline-none dark:border-neutral-700";
const enter = (e: React.KeyboardEvent<HTMLInputElement>) => e.key === "Enter" && e.currentTarget.blur();

// Grupos de adicionais pagos (ex.: "Adicionais hambúrguer"). Cada produto escolhe um grupo no "Editar produto".
export function GerenciarAdicionais({ empresaId, grupos, mudar, fechar }: {
  empresaId: string; grupos: GrupoAdicionais[]; mudar: (g: GrupoAdicionais[]) => void; fechar: () => void;
}) {
  const trocarGrupo = (id: string, f: (g: GrupoAdicionais) => GrupoAdicionais) => mudar(grupos.map((g) => (g.id === id ? f(g) : g)));

  async function novoGrupo() {
    const { data, error } = await supabase.from("grupos_adicionais")
      .insert({ empresa_id: empresaId, nome: "Novo grupo" }).select("id, nome").single();
    if (error) return toast.erro(error.message);
    mudar([...grupos, { ...data, adicionais: [] }]);
  }

  async function renomear(g: GrupoAdicionais, nome: string) {
    if (!nome) return toast.erro("O nome do grupo não pode ficar vazio");
    if (nome === g.nome) return;
    const { error } = await supabase.from("grupos_adicionais").update({ nome }).eq("id", g.id);
    if (error) return toast.erro(error.message);
    trocarGrupo(g.id, (x) => ({ ...x, nome }));
    toast.salvo("Salvo");
  }

  async function excluirGrupo(g: GrupoAdicionais) {
    if (!confirm(`Excluir o grupo "${g.nome}"? Os produtos ligados a ele ficam sem adicionais.`)) return;
    const { error } = await supabase.from("grupos_adicionais").delete().eq("id", g.id);
    if (error) return toast.erro(error.message);
    mudar(grupos.filter((x) => x.id !== g.id));
  }

  async function novoAdicional(g: GrupoAdicionais) {
    const { data, error } = await supabase.from("adicionais")
      .insert({ empresa_id: empresaId, grupo_id: g.id, nome: "Novo adicional", preco: 0, ordem: g.adicionais.length })
      .select("id, grupo_id, nome, preco, disponivel, ordem").single();
    if (error) return toast.erro(error.message);
    trocarGrupo(g.id, (x) => ({ ...x, adicionais: [...x.adicionais, data] }));
  }

  async function atualizar(a: Adicional, campos: Partial<Adicional>) {
    const { error } = await supabase.from("adicionais").update(campos).eq("id", a.id);
    if (error) return toast.erro(error.message);
    trocarGrupo(a.grupo_id, (x) => ({ ...x, adicionais: x.adicionais.map((y) => (y.id === a.id ? { ...y, ...campos } : y)) }));
    toast.salvo("Salvo");
  }

  async function excluir(a: Adicional) {
    const { error } = await supabase.from("adicionais").delete().eq("id", a.id);
    if (error) return toast.erro(error.message);
    trocarGrupo(a.grupo_id, (x) => ({ ...x, adicionais: x.adicionais.filter((y) => y.id !== a.id) }));
  }

  return (
    <Modal titulo="Adicionais" fechar={fechar} tamanho="sm:max-w-2xl">
      <div className="space-y-4 p-4">
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          Crie um grupo (ex.: &quot;Adicionais hambúrguer&quot;) com os extras e o preço de cada um. Depois, em
          <b> Editar produto</b>, ligue &quot;Adicionais&quot; e escolha o grupo. O cliente marca quantos quiser.
        </p>
        {grupos.map((g) => (
          <section key={g.id} className="space-y-2 rounded-xl border border-neutral-200 p-3 dark:border-neutral-800">
            <div className="flex items-center gap-2">
              <input key={g.nome} defaultValue={g.nome} maxLength={60} aria-label="Nome do grupo" onKeyDown={enter}
                onBlur={(e) => { const v = e.target.value.trim(); if (!v) e.target.value = g.nome; renomear(g, v); }}
                className={`${campo} min-w-0 flex-1 font-semibold`} />
              <button onClick={() => excluirGrupo(g)} aria-label={`Excluir grupo ${g.nome}`}
                className="flex size-10 items-center justify-center rounded-lg text-red-600 hover:bg-red-50 dark:hover:bg-red-950"><Trash2 className="size-4" /></button>
            </div>
            <ul className="space-y-2">
              {g.adicionais.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-2">
                  <input key={a.nome} defaultValue={a.nome} maxLength={60} aria-label="Nome do adicional" onKeyDown={enter}
                    onBlur={(e) => {
                      const v = e.target.value.trim();
                      if (!v) { e.target.value = a.nome; return toast.erro("O nome não pode ficar vazio"); }
                      if (v !== a.nome) atualizar(a, { nome: v });
                    }}
                    className={`${campo} min-w-0 flex-1 basis-40`} />
                  <label className={`${campo} flex w-28 items-center`}>
                    <span className="text-sm text-neutral-500">R$</span>
                    <input key={a.preco} defaultValue={mostrarPreco(a.preco)} inputMode="decimal" aria-label={`Preço de ${a.nome}`} onKeyDown={enter}
                      onBlur={(e) => {
                        const v = lerPreco(e.target.value);
                        if (Number.isNaN(v) || v < 0 || v > 99999) { e.target.value = mostrarPreco(a.preco); return toast.erro("Preço inválido"); }
                        if (v !== a.preco) atualizar(a, { preco: v });
                      }}
                      className="w-full min-w-0 bg-transparent px-1 text-right tabular-nums focus:outline-none" />
                  </label>
                  <button role="switch" aria-checked={a.disponivel} onClick={() => atualizar(a, { disponivel: !a.disponivel })}
                    className={`h-8 rounded-full px-2.5 text-xs font-bold ${a.disponivel
                      ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                      : "bg-neutral-200 text-neutral-600 dark:bg-neutral-700 dark:text-neutral-300"}`}>
                    {a.disponivel ? "Disponível" : "Esgotado"}
                  </button>
                  <button onClick={() => excluir(a)} aria-label={`Excluir ${a.nome}`}
                    className="flex size-10 items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"><Trash2 className="size-4" /></button>
                </li>
              ))}
            </ul>
            <button onClick={() => novoAdicional(g)} className="flex h-10 items-center gap-1.5 text-sm font-semibold text-rose-600">
              <Plus className="size-4" /> Adicional
            </button>
          </section>
        ))}
        <button onClick={novoGrupo}
          className="flex h-12 w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed border-neutral-300 font-semibold text-neutral-600 hover:border-rose-400 hover:text-rose-600 dark:border-neutral-700 dark:text-neutral-300">
          <Plus className="size-5" /> Novo grupo
        </button>
      </div>
    </Modal>
  );
}
