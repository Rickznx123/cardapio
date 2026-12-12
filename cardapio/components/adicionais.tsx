"use client";

import { Check } from "lucide-react";
import { type AdicionalPublico, brl } from "@/lib/tipos";

// Adicionais opcionais do item: o cliente marca quantos quiser. Botões grandes (celular).
export function EscolhaAdicionais({ opcoes, valor, mudar, compacto = false }: {
  opcoes: AdicionalPublico[]; valor: string[]; mudar: (ids: string[]) => void; compacto?: boolean;
}) {
  if (!opcoes.length) return null;
  return (
    <fieldset className="space-y-2">
      <legend className={`font-semibold ${compacto ? "mb-1 text-sm" : "mb-2"}`}>Adicionais <span className="font-normal text-neutral-500">(opcional)</span></legend>
      <div className={compacto ? "flex flex-wrap gap-2" : "space-y-2"}>
        {opcoes.map((a) => {
          const marcado = valor.includes(a.id);
          return (
            <button key={a.id} type="button" role="checkbox" aria-checked={marcado}
              onClick={() => mudar(marcado ? valor.filter((id) => id !== a.id) : [...valor, a.id])}
              className={`flex items-center gap-3 rounded-xl border-2 text-left ${compacto ? "h-10 px-3 text-sm" : "h-12 w-full px-3"} ${
                marcado ? "border-(--cor) bg-(--cor)/10" : "border-neutral-200 dark:border-neutral-700"}`}>
              <span className={`flex size-5 shrink-0 items-center justify-center rounded border-2 ${marcado ? "border-(--cor) bg-(--cor) text-(--cor-texto)" : "border-neutral-400"}`}>
                {marcado && <Check className="size-3.5" />}
              </span>
              <span className={compacto ? "" : "flex-1"}>{a.nome}</span>
              <span className="text-neutral-500 dark:text-neutral-400">+ {brl(a.preco)}</span>
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}
