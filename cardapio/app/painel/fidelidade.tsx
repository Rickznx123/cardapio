"use client";

import { useEffect, useState } from "react";
import { toast } from "@/components/toast";
import { brl } from "@/lib/tipos";
import { input, rotulo, supabase } from "./ui";

const CAMPOS = "fidelidade_ativa, fidelidade_pontos_por_real, fidelidade_pontos_resgate, fidelidade_valor_resgate";
type Config = { fidelidade_ativa: boolean; fidelidade_pontos_por_real: number; fidelidade_pontos_resgate: number; fidelidade_valor_resgate: number };

// Programa de pontos: regras em empresas.fidelidade_*; ganho e resgate acontecem no banco (migration 029).
export function Fidelidade({ empresaId }: { empresaId: string }) {
  const [config, setConfig] = useState<Config>({
    fidelidade_ativa: false, fidelidade_pontos_por_real: 1, fidelidade_pontos_resgate: 100, fidelidade_valor_resgate: 10,
  });
  const [carregado, setCarregado] = useState(false);
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    supabase.from("empresas").select(CAMPOS).eq("id", empresaId).single().then(({ data, error }) => {
      if (error) toast.erro(error.message);
      else setConfig(data as Config);
      setCarregado(true);
    });
  }, [empresaId]);

  const alterar = <K extends keyof Config>(chave: K, valor: Config[K]) => setConfig((c) => ({ ...c, [chave]: valor }));

  async function salvar(e: React.FormEvent) {
    e.preventDefault();
    setSalvando(true);
    const { error } = await supabase.from("empresas").update(config).eq("id", empresaId);
    setSalvando(false);
    if (error) return toast.erro(error.message);
    toast.ok("Programa de fidelidade salvo");
  }

  const campo = (chave: Exclude<keyof Config, "fidelidade_ativa">, titulo: string, step: string) => (
    <label><span className={rotulo}>{titulo}</span><input type="number" min={step} step={step} required value={config[chave]}
      onChange={(e) => alterar(chave, Number(e.target.value))} className={input} /></label>
  );

  return (
    <form onSubmit={salvar} className="space-y-4 rounded-2xl border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
      <label className="flex items-center gap-3 font-semibold">
        <input type="checkbox" checked={config.fidelidade_ativa} onChange={(e) => alterar("fidelidade_ativa", e.target.checked)} className="size-5 accent-rose-600" />
        Ativar programa de pontos
      </label>
      <div className="grid gap-3 sm:grid-cols-3">
        {campo("fidelidade_pontos_por_real", "Pontos por R$ 1 gasto", "0.01")}
        {campo("fidelidade_pontos_resgate", "Pontos para trocar", "1")}
        {campo("fidelidade_valor_resgate", "Desconto da troca (R$)", "0.01")}
      </div>
      <p className="text-sm text-neutral-600 dark:text-neutral-400">
        Pedido de {brl(50)} = {Math.floor(50 * config.fidelidade_pontos_por_real)} pontos.
        A cada {config.fidelidade_pontos_resgate} pontos o cliente ganha {brl(config.fidelidade_valor_resgate)} de desconto no cardápio online.
        Os pontos entram quando o pedido é entregue ou pago (cardápio online e balcão, com telefone), não vencem,
        e voltam se o pedido for cancelado. A taxa de entrega não conta.
      </p>
      <button disabled={salvando || !carregado} className="h-11 rounded-lg bg-rose-600 px-4 font-semibold text-white disabled:opacity-50">
        {salvando ? "Salvando…" : "Salvar"}
      </button>
    </form>
  );
}
