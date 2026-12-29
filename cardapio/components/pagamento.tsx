"use client";

import { useState } from "react";
import { Banknote, Check, Copy, CreditCard, QrCode } from "lucide-react";
import { brl, FORMAS, type FormaPagamento, TODAS_FORMAS } from "@/lib/tipos";

const ICONES: Record<FormaPagamento, typeof Banknote> = {
  dinheiro: Banknote, pix: QrCode, cartao_credito: CreditCard, cartao_debito: CreditCard,
};

// Destaque usa --cor (cor da loja no cardápio; rosa nas áreas da equipe).
// `formas`: só as aceitas pela loja (empresas.formas_pagamento); padrão = todas.
export function EscolhaPagamento({ valor, mudar, formas = TODAS_FORMAS }: {
  valor: FormaPagamento | null; mudar: (f: FormaPagamento) => void; formas?: readonly FormaPagamento[];
}) {
  return (
    <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Forma de pagamento">
      {TODAS_FORMAS.filter((f) => formas.includes(f)).map((f) => {
        const Icone = ICONES[f];
        return (
          <button key={f} type="button" role="radio" aria-checked={valor === f} onClick={() => mudar(f)}
            className={`flex min-h-14 items-center gap-2 rounded-xl border-2 px-3 text-left text-sm font-semibold ${
              valor === f ? "border-(--cor) bg-(--cor)/10" : "border-neutral-200 dark:border-neutral-700"}`}>
            <Icone className="size-5 shrink-0" /> {FORMAS[f]}
          </button>
        );
      })}
    </div>
  );
}

// "Precisa de troco? Para quanto?" — valor em texto ("50" ou "50,00"); vazio = sem troco.
export function CampoTroco({ total, valor, mudar }: { total: number; valor: string | null; mudar: (v: string | null) => void }) {
  const numero = valor ? Number(valor.replace(",", ".")) : 0;
  const invalido = valor !== null && valor !== "" && !(numero >= total);
  return (
    <div className="space-y-2">
      <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
        <input type="checkbox" checked={valor !== null} onChange={(e) => mudar(e.target.checked ? "" : null)}
          className="size-5 accent-(--cor)" />
        Precisa de troco?
      </label>
      {valor !== null && (
        <label className="block">
          <span className="mb-1 block text-sm">Troco para quanto?</span>
          <input value={valor} onChange={(e) => mudar(e.target.value.replace(/[^\d,.]/g, ""))} inputMode="decimal"
            placeholder="Ex.: 100,00" required aria-invalid={invalido}
            className="h-12 w-full rounded-xl border border-neutral-300 bg-transparent px-4 text-base dark:border-neutral-700" />
          {invalido && <span className="mt-1 block text-sm text-red-600">Precisa ser pelo menos {brl(total)}.</span>}
        </label>
      )}
    </div>
  );
}

// Converte o texto do troco para número (ou null). Use antes de enviar.
export const trocoNumero = (v: string | null) => (v ? Number(v.replace(",", ".")) || null : null);
export const trocoInvalido = (v: string | null, total: number) => v !== null && !(Number((v || "0").replace(",", ".")) >= total);

// Chave Pix da loja com botão de copiar (checkout e página do pedido). Sem clipboard, a chave fica selecionável.
export function ChavePix({ chave }: { chave: string }) {
  const [copiada, setCopiada] = useState<boolean | null>(null);
  async function copiar() {
    try { await navigator.clipboard.writeText(chave); setCopiada(true); } catch { setCopiada(false); }
  }
  return (
    <div className="space-y-2 rounded-2xl border border-neutral-200 p-3 text-sm">
      <p className="font-medium">Chave Pix da loja</p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded-lg bg-neutral-100 px-2 py-2 text-neutral-900 select-all">{chave}</code>
        <button type="button" onClick={copiar}
          className="flex h-11 shrink-0 items-center gap-1 rounded-xl bg-[var(--cor)] px-3 font-semibold text-white">
          {copiada ? <Check className="size-4" /> : <Copy className="size-4" />} {copiada ? "Copiada" : "Copiar"}
        </button>
      </div>
      <p className="text-neutral-500" aria-live="polite">
        {copiada === false ? "Não deu para copiar: toque e segure na chave para copiar. " : ""}
        Pague no app do seu banco e envie o comprovante pelo WhatsApp da loja.
      </p>
    </div>
  );
}
