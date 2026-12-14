"use client";

import { Check, Plus } from "lucide-react";
import { type AdicionalPublico, brl } from "@/lib/tipos";

// Adicionais opcionais: marca quantos quiser. Lista no cardápio do cliente; grade de 2 colunas (compacto) na equipe.
export function EscolhaAdicionais({ opcoes, valor, mudar, compacto = false }: {
  opcoes: AdicionalPublico[]; valor: string[]; mudar: (ids: string[]) => void; compacto?: boolean;
}) {
  if (!opcoes.length) return null;
  return (
    <div role="group" aria-label="Adicionais" className={compacto ? "grid grid-cols-2 gap-2" : "divide-y divide-neutral-200"}>
      {opcoes.map((a) => {
        const marcado = valor.includes(a.id);
        return (
          <button key={a.id} type="button" role="checkbox" aria-checked={marcado}
            onClick={() => mudar(marcado ? valor.filter((id) => id !== a.id) : [...valor, a.id])}
            className={`flex w-full items-center gap-2 text-left ${compacto
              ? `min-h-14 rounded-xl border px-3 py-1.5 ${marcado ? "border-(--cor) bg-(--cor)/10" : "border-neutral-300 dark:border-neutral-700"}`
              : "min-h-16 py-2"}`}>
            <span className="min-w-0 flex-1">
              <span className={`block leading-tight wrap-anywhere ${compacto ? "text-sm" : ""} ${marcado ? "font-semibold" : "font-medium"}`}>{a.nome}</span>
              <span className="block text-sm text-neutral-500 tabular-nums dark:text-neutral-400">+ {brl(a.preco)}</span>
            </span>
            <span aria-hidden className={`flex shrink-0 items-center justify-center rounded-full ${compacto ? "size-6" : "size-9"} ${
              marcado ? "bg-(--cor) text-(--cor-texto)" : "bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-200"}`}>
              {marcado ? <Check className={compacto ? "size-4" : "size-5"} /> : <Plus className={compacto ? "size-4" : "size-5"} />}
            </span>
          </button>
        );
      })}
    </div>
  );
}
