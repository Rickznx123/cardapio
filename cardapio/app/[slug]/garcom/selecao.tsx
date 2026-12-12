"use client";

import { useState } from "react";
import { CircleCheck, X } from "lucide-react";
import { SeletorItens, useCardapio } from "@/components/seletor-itens";
import { toast } from "@/components/toast";
import { type LinhaCarrinho, paraRpc, precoLinha } from "@/lib/linhas";
import { createClient } from "@/lib/supabase/client";
import { brl } from "@/lib/tipos";

const supabase = createClient();

export function Selecao({ empresaId, mesa, cancelar, enviado }: {
  empresaId: string; mesa: { id: string; numero: number }; cancelar: () => void; enviado: () => void;
}) {
  const cardapio = useCardapio(empresaId);
  const [linhas, setLinhas] = useState<LinhaCarrinho[]>([]);
  const [obsGeral, setObsGeral] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [sucesso, setSucesso] = useState(false);
  const [perguntando, setPerguntando] = useState(false);

  const precoAdicional = (id: string) => cardapio?.adicionais.find((a) => a.id === id)?.preco ?? 0;
  const preco = (l: LinhaCarrinho) => precoLinha(cardapio?.itens.find((i) => i.id === l.item_id)?.preco ?? 0, l, precoAdicional);
  const qtd = linhas.reduce((s, l) => s + l.quantidade, 0);
  const total = linhas.reduce((s, l) => s + preco(l) * l.quantidade, 0);

  async function enviar(imprimir: boolean) {
    setPerguntando(false);
    setEnviando(true);
    const { error } = await supabase.rpc("criar_pedido_mesa", {
      p_mesa_id: mesa.id,
      p_itens: paraRpc(linhas),
      p_observacao: obsGeral.trim() || null,
      p_imprimir: imprimir,
    });
    if (error) {
      setEnviando(false);
      return toast.erro(error.message);
    }
    navigator.vibrate?.(80);
    setSucesso(true);
    setTimeout(enviado, 1300);
  }

  if (sucesso) {
    return (
      <main role="status" className="animate-surgir fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-emerald-600 text-white">
        <CircleCheck className="size-24" strokeWidth={1.5} />
        <p className="text-3xl font-bold">Pedido enviado!</p>
        <p className="text-xl">Mesa {mesa.numero} · {qtd} {qtd === 1 ? "item" : "itens"}</p>
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-2xl pb-44">
      <header className="flex h-16 items-center gap-2 border-b border-neutral-200 bg-white px-3 dark:border-neutral-800 dark:bg-neutral-900">
        <button onClick={cancelar} aria-label="Cancelar e voltar"
          className="flex size-12 items-center justify-center rounded-full active:bg-neutral-200 dark:active:bg-neutral-800">
          <X className="size-6" />
        </button>
        <h1 className="text-xl font-bold">Mesa {mesa.numero}</h1>
      </header>

      {cardapio ? (
        <SeletorItens categorias={cardapio.categorias} itens={cardapio.itens} adicionais={cardapio.adicionais} linhas={linhas} setLinhas={setLinhas} />
      ) : (
        <div className="space-y-3 p-3">{[0, 1, 2, 3].map((n) => <div key={n} className="h-16 animate-pulse rounded-xl bg-neutral-100 dark:bg-neutral-800" />)}</div>
      )}

      {qtd > 0 && (
        <div className="fixed inset-x-0 bottom-0 space-y-2 border-t border-neutral-200 bg-(--background) p-3 pb-[max(env(safe-area-inset-bottom),0.75rem)] dark:border-neutral-800">
          <input value={obsGeral} onChange={(e) => setObsGeral(e.target.value)} placeholder="Observação do pedido (opcional)"
            aria-label="Observação do pedido"
            className="mx-auto block h-12 w-full max-w-2xl rounded-xl border border-neutral-300 bg-transparent px-3 text-base dark:border-neutral-700" />
          <button disabled={enviando} onClick={() => setPerguntando(true)}
            className="mx-auto flex h-16 w-full max-w-2xl items-center justify-between rounded-2xl bg-rose-600 px-5 text-xl font-semibold text-white active:bg-rose-700 disabled:opacity-60">
            <span>{enviando ? "Enviando…" : `Enviar (${qtd})`}</span>
            <span>{brl(total)}</span>
          </button>
        </div>
      )}

      {perguntando && (
        <div role="dialog" aria-modal="true" aria-labelledby="pergunta-imprimir" onClick={() => setPerguntando(false)}
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-3 sm:items-center">
          <div onClick={(e) => e.stopPropagation()}
            className="animate-surgir w-full max-w-md space-y-3 rounded-2xl bg-(--background) p-5 pb-[max(env(safe-area-inset-bottom),1.25rem)]">
            <h2 id="pergunta-imprimir" className="text-xl font-bold">Imprimir este pedido?</h2>
            <p className="text-neutral-600 dark:text-neutral-400">Mesa {mesa.numero} · {qtd} {qtd === 1 ? "item" : "itens"} · {brl(total)}</p>
            <button autoFocus onClick={() => enviar(true)}
              className="flex h-16 w-full items-center justify-center rounded-2xl bg-rose-600 text-xl font-semibold text-white active:bg-rose-700">
              Imprimir e enviar
            </button>
            <button onClick={() => enviar(false)}
              className="flex h-14 w-full items-center justify-center rounded-2xl border border-neutral-300 text-lg font-semibold active:bg-neutral-100 dark:border-neutral-700 dark:active:bg-neutral-800">
              Só lançar na comanda
            </button>
            <button onClick={() => setPerguntando(false)} className="h-12 w-full text-neutral-500">Voltar</button>
          </div>
        </div>
      )}
    </main>
  );
}
