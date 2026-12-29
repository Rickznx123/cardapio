"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Bike, ChefHat, CircleCheck, CircleX, Clock, MessageCircle, PackageCheck, Receipt, Store } from "lucide-react";
import { ChavePix } from "@/components/pagamento";
import { varsCor } from "@/lib/cor";
import { SITE_URL } from "@/lib/marca";
import { createPublicoClient as createClient } from "@/lib/supabase/publico";
import { brl, FORMAS, type PedidoPublico, rotuloDesconto, STATUS, valoresItem } from "@/lib/tipos";

const supabase = createClient();
const ETAPAS = [
  { s: "novo", Icone: Receipt },
  { s: "preparo", Icone: ChefHat },
  { s: "pronto", Icone: PackageCheck },
  { s: "saiu", Icone: Bike },
  { s: "entregue", Icone: CircleCheck },
] as const;

type DadosCliente = { nome: string; telefone: string; endereco: string };

function mensagemWhatsApp(p: PedidoPublico, link: string, c: DadosCliente | null) {
  const quando = new Date(p.created_at);
  const fuso = { timeZone: "America/Cuiaba" } as const;
  return [
    `👋 Venho de ${link}`,
    `📅 ${quando.toLocaleDateString("pt-BR", fuso)} ⏰ ${quando.toLocaleTimeString("pt-BR", { ...fuso, hour: "2-digit", minute: "2-digit" })}`,
    "",
    `*Pedido #${p.numero}*`,
    `*Tipo de serviço: ${p.tipo === "entrega" ? "Delivery" : "Retirada no local"}*`,
    "",
    ...(c ? [`Nome: ${c.nome}`, `Telefone: ${c.telefone}`] : []),
    ...(p.tipo === "entrega" && (c?.endereco || p.bairro_nome)
      ? [`Endereço: ${[p.bairro_nome, c?.endereco].filter(Boolean).join(", ")}`] : []),
    ...(c || p.tipo === "entrega" ? [""] : []),
    "📝 *Produtos*",
    ...p.itens.flatMap((i) => [
      `*X${i.quantidade} ${i.nome}  ${brl(valoresItem(i).base)}*`,
      ...(i.ponto_carne ? [`   Ponto: ${i.ponto_carne}`] : []),
      ...valoresItem(i).extras.map((e) => `   ${e.texto}  ${brl(e.valor)}`),
      ...(i.observacao ? [`   Obs: ${i.observacao}`] : []),
    ]),
    "",
    `Subtotal: ${brl(p.subtotal)}`,
    ...(p.desconto > 0 ? [`${rotuloDesconto(p.cupom, p.pontos_usados)}: -${brl(p.desconto)}`] : []),
    ...(p.tipo === "entrega" ? [`Delivery: ${brl(p.taxa)}`] : []),
    `*Total: ${brl(p.total)}*`,
    "",
    "💲 *Pagamento*",
    `Estado do pagamento: ${p.pago ? "Pago" : "Não pago"}`,
    `*Total a pagar: ${brl(p.pago ? 0 : p.total)}*`,
    ...(p.forma_pagamento ? [`Forma: ${FORMAS[p.forma_pagamento]}`] : []),
    ...(p.troco_para != null ? [`Troco para ${brl(p.troco_para)}`] : []),
    "",
    "👆 Por favor, envie-nos esta mensagem agora. Assim que recebermos estaremos atendendo você.",
  ].join("\n");
}

type Empresa = { nome: string; whatsapp: string | null; cor_primaria: string | null; pix_chave: string | null };

export function Pedido() {
  const { slug, id } = useParams<{ slug: string; id: string }>();
  const [p, setP] = useState<PedidoPublico | null>();
  const [empresa, setEmpresa] = useState<Empresa | null>(null);
  const [cliente, setCliente] = useState<DadosCliente | null>(null);

  useEffect(() => {
    try { setCliente(JSON.parse(sessionStorage.getItem(`pedido:${id}`) ?? "null")); } catch {}
  }, [id]);

  useEffect(() => {
    supabase.from("empresas").select("nome, whatsapp, cor_primaria, pix_chave").eq("slug", slug).maybeSingle()
      .then(({ data }) => setEmpresa(data));
  }, [slug]);

  // Atualiza o status a cada 20s até o pedido terminar (anon não tem Realtime em pedidos).
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const buscar = () =>
      supabase.rpc("ver_pedido_publico", { p_slug: slug, p_id: id }).then(({ data, error }) => {
        const ped = error ? null : (data as PedidoPublico | null);
        setP(ped);
        if (ped && ped.status !== "entregue" && ped.status !== "cancelado") timer = setTimeout(buscar, 20_000);
      });
    buscar();
    return () => clearTimeout(timer);
  }, [slug, id]);

  const casca = (filhos: React.ReactNode) => (
    <div style={varsCor(empresa?.cor_primaria ?? null)} className="min-h-dvh flex-1 bg-neutral-50 px-4 py-6 text-neutral-900">
      <main className="mx-auto w-full max-w-md space-y-4">{filhos}</main>
    </div>
  );

  if (p === undefined) {
    return casca(<div className="h-64 animate-pulse rounded-3xl bg-neutral-200" aria-label="Carregando" />);
  }
  if (p === null) {
    return casca(
      <div className="space-y-3 rounded-3xl bg-white p-8 text-center shadow-sm">
        <h1 className="text-xl font-bold">Pedido não encontrado</h1>
        <Link href={`/${slug}`} className="inline-block font-medium text-(--cor) underline">Voltar ao cardápio</Link>
      </div>,
    );
  }

  // "Saiu para entrega" só existe na entrega.
  const etapas = ETAPAS.filter((e) => e.s !== "saiu" || p.tipo === "entrega");
  const etapa = etapas.findIndex((e) => e.s === p.status);
  const cancelado = p.status === "cancelado";
  const aguardandoAceite = p.status === "aguardando_aceite";

  return casca(
    <>
      <section className="rounded-3xl bg-white p-6 text-center shadow-sm">
        {cancelado ? (
          <CircleX className="mx-auto size-16 text-red-600" />
        ) : aguardandoAceite ? (
          <Clock className="mx-auto size-16 text-amber-500" />
        ) : (
          <CircleCheck className="mx-auto size-16 text-emerald-600" />
        )}
        <p className="mt-2 text-sm text-neutral-500">{empresa?.nome}</p>
        <h1 className="text-3xl font-bold">Pedido #{p.numero}</h1>
        <p className="mt-1 flex items-center justify-center gap-1 text-sm text-neutral-600">
          {p.tipo === "entrega" ? <Bike className="size-4" /> : <Store className="size-4" />}
          {p.tipo === "entrega" ? `Entrega · ${p.bairro_nome}` : "Retirada no local"}
        </p>

        {cancelado ? (
          <p className="mt-4 rounded-xl bg-red-50 p-3 font-semibold text-red-700">Pedido cancelado. Fale com o estabelecimento.</p>
        ) : aguardandoAceite ? (
          <p className="mt-4 rounded-xl bg-amber-50 p-3 font-semibold text-amber-900">
            Aguardando confirmação do restaurante
          </p>
        ) : (
          <ol className={`mt-6 grid gap-1 ${etapas.length === 5 ? "grid-cols-5" : "grid-cols-4"}`} aria-label="Andamento do pedido">
            {etapas.map(({ s, Icone }, n) => (
              <li key={s} aria-current={n === etapa ? "step" : undefined} className="flex flex-col items-center gap-1">
                <span className={`flex size-11 items-center justify-center rounded-full ${
                  n < etapa ? "bg-(--cor)/15 text-(--cor)" : n === etapa ? "bg-(--cor) text-(--cor-texto) ring-4 ring-(--cor)/20" : "bg-neutral-100 text-neutral-400"}`}>
                  <Icone className="size-5" />
                </span>
                <span className={`text-xs ${n <= etapa ? "font-semibold" : "text-neutral-400"}`}>{STATUS[s]}</span>
              </li>
            ))}
          </ol>
        )}
        {!cancelado && p.status !== "entregue" && (
          <p className="mt-4 text-xs text-neutral-400">Esta página se atualiza sozinha.</p>
        )}
      </section>

      <section className="rounded-3xl bg-white p-5 shadow-sm">
        <ul className="space-y-2">
          {p.itens.map((i, n) => (
            <li key={n}>
              <div className="flex justify-between gap-2"><span>{i.quantidade}x {i.nome}</span><span>{brl(valoresItem(i).base)}</span></div>
              {i.ponto_carne && <p className="text-sm font-medium text-rose-700">Ponto: {i.ponto_carne}</p>}
              {valoresItem(i).extras.map((e, k) => <p key={k} className="flex justify-between gap-2 text-sm font-medium text-emerald-700"><span>{e.texto}</span><span>{brl(e.valor)}</span></p>)}
              {i.observacao && <p className="text-sm text-neutral-500">» {i.observacao}</p>}
            </li>
          ))}
        </ul>
        <dl className="mt-3 space-y-1 border-t border-neutral-200 pt-3 text-neutral-600">
          <div className="flex justify-between"><dt>Subtotal</dt><dd>{brl(p.subtotal)}</dd></div>
          {p.tipo === "entrega" && <div className="flex justify-between"><dt>Entrega</dt><dd>{brl(p.taxa)}</dd></div>}
          {p.desconto > 0 && <div className="flex justify-between text-emerald-700"><dt>{rotuloDesconto(p.cupom, p.pontos_usados)}</dt><dd>−{brl(p.desconto)}</dd></div>}
          <div className="flex justify-between text-lg font-bold text-neutral-900"><dt>Total</dt><dd>{brl(p.total)}</dd></div>
          {p.forma_pagamento && (
            <div className="flex justify-between pt-1">
              <dt>Pagamento</dt>
              <dd>{FORMAS[p.forma_pagamento]}{p.troco_para != null && ` · troco para ${brl(p.troco_para)}`}</dd>
            </div>
          )}
        </dl>
      </section>

      {p.forma_pagamento === "pix" && !p.pago && p.status !== "cancelado" && empresa?.pix_chave && <ChavePix chave={empresa.pix_chave} />}

      {empresa?.whatsapp && (
        <a href={`https://wa.me/${empresa.whatsapp}?text=${encodeURIComponent(mensagemWhatsApp(p, `${SITE_URL}/${slug}/pedido/${id}`, cliente))}`}
          target="_blank" rel="noopener noreferrer"
          className="flex h-14 items-center justify-center gap-2 rounded-2xl bg-emerald-700 hover:bg-emerald-800 text-lg font-semibold text-white shadow-sm">
          <MessageCircle className="size-6" /> Enviar no WhatsApp
        </a>
      )}

      <Link href={`/${slug}`} className="block text-center text-sm font-medium text-neutral-600 underline">Voltar ao cardápio</Link>
    </>,
  );
}
