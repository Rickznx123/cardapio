"use client";

import { useEffect, useState } from "react";
import { MessageCircle } from "lucide-react";
import { Modal } from "@/components/modal";
import { EscolhaPagamento } from "@/components/pagamento";
import { toast } from "@/components/toast";
import { createClient } from "@/lib/supabase/client";
import { linkWhatsApp } from "@/lib/telefone";
import { brl, type FormaPagamento } from "@/lib/tipos";
import { AbrirCaixa, useCaixaAberto } from "../caixa-aberto";

const supabase = createClient();
type PedidoFiado = { id: string; numero: number; created_at: string; total: number; cliente_id: string | null; cliente_nome: string | null; cliente_telefone: string | null };
type Conta = { chave: string; nome: string; telefone: string | null; pedidos: PedidoFiado[]; total: number };

// Pedidos "no fiado" ainda não pagos, agrupados por cliente. Receber quita a conta toda no caixa aberto.
export function Fiado({ empresaId, formas }: { empresaId: string; formas: FormaPagamento[] }) {
  const [contas, setContas] = useState<Conta[] | null>(null);
  const [recebendo, setRecebendo] = useState<Conta | null>(null);
  const [versao, setVersao] = useState(0);

  useEffect(() => {
    supabase.from("pedidos").select("id, numero, created_at, total, cliente_id, cliente_nome, cliente_telefone")
      .eq("empresa_id", empresaId).eq("fiado", true).eq("pago", false).neq("status", "cancelado").order("created_at")
      .then(({ data, error }) => {
        if (error) return toast.erro(error.message);
        const mapa = new Map<string, Conta>();
        for (const p of (data ?? []) as PedidoFiado[]) {
          const chave = p.cliente_id ?? p.cliente_telefone ?? p.id;
          const c = mapa.get(chave) ?? { chave, nome: p.cliente_nome || p.cliente_telefone || "Sem nome", telefone: p.cliente_telefone, pedidos: [], total: 0 };
          c.pedidos.push(p);
          c.total += Number(p.total);
          mapa.set(chave, c);
        }
        setContas([...mapa.values()].sort((a, b) => b.total - a.total));
      });
  }, [empresaId, versao]);

  if (!contas) return <div className="h-40 animate-pulse rounded-2xl bg-neutral-200 dark:bg-neutral-800" aria-label="Carregando fiado" />;
  const totalGeral = contas.reduce((s, c) => s + c.total, 0);

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/40">
        <p className="text-sm text-neutral-600 dark:text-neutral-300">Total a receber no fiado</p>
        <p className="text-3xl font-bold tabular-nums">{brl(totalGeral)}</p>
        <p className="mt-1 text-xs text-neutral-500">Para lançar: no pedido, toque em Pagar → &quot;Pôr no fiado&quot;.</p>
      </div>
      {!contas.length && <p className="p-6 text-center text-neutral-500">Ninguém devendo no momento.</p>}
      <ul className="space-y-3">
        {contas.map((c) => (
          <li key={c.chave} className="rounded-2xl border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{c.nome}</p>
                {c.telefone && <p className="text-sm text-neutral-500">{c.telefone}</p>}
              </div>
              {c.telefone && linkWhatsApp(c.telefone) && (
                <a href={linkWhatsApp(c.telefone)!} target="_blank" rel="noreferrer" aria-label={`WhatsApp de ${c.nome}`}
                  className="flex size-10 items-center justify-center rounded-lg text-emerald-700 hover:bg-emerald-50 dark:hover:bg-emerald-950"><MessageCircle className="size-5" /></a>
              )}
              <button onClick={() => setRecebendo(c)} className="h-10 rounded-lg bg-emerald-600 px-3 font-semibold text-white">
                Receber {brl(c.total)}
              </button>
            </div>
            <ul className="mt-2 divide-y divide-neutral-100 text-sm dark:divide-neutral-800">
              {c.pedidos.map((p) => (
                <li key={p.id} className="flex justify-between py-1.5">
                  <span>#{p.numero} · {new Date(p.created_at).toLocaleDateString("pt-BR")}</span>
                  <span className="tabular-nums">{brl(Number(p.total))}</span>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      {recebendo && (
        <Receber conta={recebendo} empresaId={empresaId} formas={formas} fechar={() => setRecebendo(null)}
          recebido={() => { setRecebendo(null); setVersao((v) => v + 1); }} />
      )}
    </div>
  );
}

function Receber({ conta, empresaId, formas, fechar, recebido }: {
  conta: Conta; empresaId: string; formas: FormaPagamento[]; fechar: () => void; recebido: () => void;
}) {
  const [caixa, recarregarCaixa] = useCaixaAberto(empresaId);
  const [forma, setForma] = useState<FormaPagamento | null>(null);
  const [salvando, setSalvando] = useState(false);

  async function receber() {
    setSalvando(true);
    // Um update só: ou quita todos os pedidos da conta, ou nenhum. pago_em/caixa_id vêm do trigger pedidos_caixa.
    const { error } = await supabase.from("pedidos").update({ pago: true, forma_pagamento: forma })
      .in("id", conta.pedidos.map((p) => p.id)).eq("pago", false);
    setSalvando(false);
    if (error) return toast.erro(error.message);
    toast.ok(`Fiado de ${conta.nome} recebido`);
    recebido();
  }

  return (
    <Modal titulo={`Receber fiado · ${conta.nome}`} fechar={fechar}
      rodape={<button disabled={!forma || !caixa || salvando} onClick={receber}
        className="h-12 w-full rounded-lg bg-emerald-600 font-semibold text-white disabled:opacity-50">
        Receber {brl(conta.total)}
      </button>}>
      <div className="space-y-4 p-5">
        <p className="text-center text-3xl font-bold tabular-nums">{brl(conta.total)}</p>
        <p className="text-center text-sm text-neutral-500">{conta.pedidos.length} pedido(s): {conta.pedidos.map((p) => `#${p.numero}`).join(", ")}</p>
        {caixa === null && <AbrirCaixa empresaId={empresaId} aberto={recarregarCaixa} compacto />}
        <EscolhaPagamento formas={formas} valor={forma} mudar={setForma} />
      </div>
    </Modal>
  );
}
