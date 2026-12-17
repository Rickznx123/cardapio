"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  Bike, Clock, Copy, CreditCard, Info, List, MapPin, MessageCircle, RotateCcw, Search, ShoppingBag, Star, Store, Timer, X,
} from "lucide-react";
import { RodapeLegal } from "@/components/links-legais";
import { Modal } from "@/components/modal";
import { useArmazenado } from "@/lib/armazenado";
import { varsCor } from "@/lib/cor";
import { temHorarios, textoDia } from "@/lib/horarios";
import { adicionarCom, type LinhaCarrinho, precoLinha } from "@/lib/linhas";
import { lerStatusLoja, type StatusLoja } from "@/lib/status-loja";
import { createPublicoClient as createClient } from "@/lib/supabase/publico";
import {
  type AdicionalPublico, type BairroPublico, brl, type CategoriaPublica, DIAS, type EmpresaPublica, FORMAS, type ItemPublico, textoTempo,
} from "@/lib/tipos";
// Carrinho/checkout só baixa quando o cliente põe o 1º item (o primeiro acesso leva só a lista).
const carregarCheckout = () => import("./checkout").then((m) => m.Checkout);
const Checkout = dynamic(carregarCheckout);
import { ItemSheet } from "./item-sheet";

export type CupomCardapio = { codigo: string; tipo: "percentual" | "valor" | "frete_gratis"; valor: number | string; pedido_minimo: number | string };
type Props = {
  empresa: EmpresaPublica; categorias: CategoriaPublica[]; itens: ItemPublico[]; bairros: BairroPublico[];
  adicionais?: AdicionalPublico[]; cupons: CupomCardapio[]; statusInicial: StatusLoja;
};
export type UltimoPedido = { em: string; linhas: LinhaCarrinho[] };

const normalizar = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const irPara = (id: string) => document.getElementById(`c-${id}`)?.scrollIntoView({ behavior: "smooth" });
const avisosFechados = new Set<string>();
const ouvintesAviso = new Set<() => void>();
const assinarAvisos = (ouvinte: () => void) => (ouvintesAviso.add(ouvinte), () => ouvintesAviso.delete(ouvinte));
const snapshotAvisoServidor = () => false;

function snapshotAviso(key: string) {
  if (avisosFechados.has(key)) return true;
  try { return sessionStorage.getItem(key) === "fechado"; }
  catch { return false; }
}

export function Cardapio({ empresa, categorias, itens: itensCache, bairros, adicionais = [], cupons, statusInicial }: Props) {
  const [salvo, setLinhas] = useArmazenado<LinhaCarrinho[]>(`carrinho:${empresa.slug}`, []);
  const [ultimo] = useArmazenado<UltimoPedido | null>(`ultimo:${empresa.slug}`, null);
  const [cupomInicial, setCupomInicial] = useState<string | null>(null);
  const [indiceCupom, setIndiceCupom] = useState(0);
  const [retornoCopia, setRetornoCopia] = useState("");
  const [codigoCopiado, setCodigoCopiado] = useState("");
  const [statusLoja, setStatusLoja] = useState(statusInicial);
  const [erroStatus, setErroStatus] = useState("");
  // A página vem do cache (até ~60 s): disponibilidade ao vivo, conferida ao abrir e junto com o horário.
  const [disponivel, setDisponivel] = useState<Map<string, boolean> | null>(null);
  const itens = useMemo(() => disponivel
    ? itensCache.map((i) => (disponivel.has(i.id) && disponivel.get(i.id) !== i.disponivel ? { ...i, disponivel: disponivel.get(i.id)! } : i))
    : itensCache, [itensCache, disponivel]);
  const [aberto, setAberto] = useState(false);
  const [itemAberto, setItemAberto] = useState<ItemPublico | null>(null);
  const [info, setInfo] = useState(false);
  // Selo de pontos: telefone guardado neste aparelho no último pedido (checkout).
  const [telefoneSalvo] = useArmazenado<string | null>(`telefone:${empresa.slug}`, null);
  const [pontos, setPontos] = useState<{ saldo: number; pontos_resgate: number; valor_resgate: number } | null>(null);
  const [verPontos, setVerPontos] = useState(false);
  const [busca, setBusca] = useState<string | null>(null);
  const podePedir = !erroStatus && statusLoja.aberto && (empresa.aceita_entrega || empresa.aceita_retirada);
  const chaveAviso = `cupom-banner:${empresa.slug}`;
  const lerAvisoFechado = useCallback(() => snapshotAviso(chaveAviso), [chaveAviso]);
  const avisoFechadoSessao = useSyncExternalStore(assinarAvisos, lerAvisoFechado, snapshotAvisoServidor);

  useEffect(() => {
    let ativo = true;
    async function atualizarStatus() {
      const supabase = createClient();
      const [{ data, error }, vivos] = await Promise.all([
        supabase.rpc("status_loja", { p_empresa_id: empresa.id }),
        supabase.from("itens").select("id, disponivel").eq("empresa_id", empresa.id),
      ]);
      if (!ativo) return;
      if (vivos.data) setDisponivel(new Map(vivos.data.map((i) => [i.id as string, i.disponivel as boolean])));
      if (error) {
        setErroStatus("Não foi possível atualizar o horário da loja. Tente recarregar o cardápio.");
        return;
      }
      try {
        setStatusLoja(lerStatusLoja(data));
        setErroStatus("");
      } catch {
        setErroStatus("O status de funcionamento recebido é inválido. Tente recarregar o cardápio.");
      }
    }
    void atualizarStatus();
    const timer = window.setInterval(() => void atualizarStatus(), 60_000);
    return () => { ativo = false; window.clearInterval(timer); };
  }, [empresa.id]);

  useEffect(() => {
    if (!telefoneSalvo) return;
    let ativo = true;
    createClient().rpc("fidelidade_cliente", { p_empresa_id: empresa.id, p_telefone: telefoneSalvo }).then(({ data }) => {
      if (ativo && data) setPontos({ saldo: Number(data.saldo), pontos_resgate: Number(data.pontos_resgate), valor_resgate: Number(data.valor_resgate) });
    });
    return () => { ativo = false; };
  }, [empresa.id, telefoneSalvo]);

  useEffect(() => {
    if (avisoFechadoSessao || cupons.length < 2) return;
    const timer = window.setInterval(() => setIndiceCupom((atual) => (atual + 1) % cupons.length), 4500);
    return () => window.clearInterval(timer);
  }, [avisoFechadoSessao, cupons.length]);

  // Ignora formato antigo e itens que saíram do cardápio ou esgotaram desde que foram pro carrinho.
  const porId = new Map(itens.filter((i) => i.disponivel).map((i) => [i.id, i]));
  const adicionalPorId = new Map(adicionais.map((a) => [a.id, a]));
  // Adicional que saiu do cardápio some da linha (não é cobrado).
  const linhas = (Array.isArray(salvo) ? salvo : []).filter((l) => porId.has(l.item_id))
    .map((l) => (l.adicionais?.length ? { ...l, adicionais: l.adicionais.filter((id) => adicionalPorId.has(id)) } : l));
  const unitario = (l: LinhaCarrinho) => precoLinha(porId.get(l.item_id)!.preco, l, (id) => adicionalPorId.get(id)?.preco ?? 0);
  const qtdItem = (id: string) => linhas.reduce((s, l) => s + (l.item_id === id ? l.quantidade : 0), 0);
  const qtd = linhas.reduce((s, l) => s + l.quantidade, 0);
  const subtotal = linhas.reduce((s, l) => s + unitario(l) * l.quantidade, 0);
  const temItens = qtd > 0;
  useEffect(() => { if (temItens) void carregarCheckout(); }, [temItens]); // pronto antes de abrir o carrinho

  const comItens = categorias.filter((c) => itens.some((i) => i.categoria_id === c.id));
  // Destaques: só disponíveis e de categorias visíveis (categorias ocultas não vêm na lista).
  const visiveisIds = new Set(comItens.map((c) => c.id));
  const destaques = itens.filter((i) => i.destaque && i.disponivel && visiveisIds.has(i.categoria_id));
  const termo = normalizar(busca?.trim() ?? "");
  const encontrados = termo
    ? itens.filter((i) => normalizar(`${i.nome} ${i.descricao ?? ""}`).includes(termo))
    : [];

  function repetir() {
    let novo = linhas;
    for (const l of ultimo?.linhas ?? []) {
      if (porId.has(l.item_id)) {
        novo = adicionarCom(novo, l.item_id, l.quantidade, l.observacao, l.ponto_carne ?? null,
          (l.adicionais ?? []).filter((id) => adicionalPorId.has(id)));
      }
    }
    setLinhas(novo);
    if (novo.length) { setAberto(true); scrollTo(0, 0); }
  }

  const card = (i: ItemPublico) => <CardItem key={i.id} item={i} qtd={qtdItem(i.id)} abrir={() => setItemAberto(i)} />;

  return (
    <div style={varsCor(empresa.cor_primaria)} className="min-h-dvh flex-1 bg-neutral-50 text-neutral-900">
      {aberto && qtd > 0 ? (
        <Checkout empresa={empresa} statusLoja={statusLoja} statusErro={erroStatus} bairros={bairros} linhas={linhas}
          porId={porId} adicionalPorId={adicionalPorId} unitario={unitario} subtotal={subtotal} cupomInicial={cupomInicial}
          setLinhas={setLinhas} fechar={() => setAberto(false)} />
      ) : (
        <main className="mx-auto w-full max-w-5xl bg-white pb-28 sm:my-4 sm:rounded-3xl sm:shadow-sm">
          {cupons.length > 0 && !avisoFechadoSessao && (
            <div className="flex items-center gap-2 bg-(--cor) px-3 py-2 text-(--cor-texto) sm:rounded-t-3xl sm:px-5">
              <span aria-hidden="true" className="shrink-0 text-lg">🎟️</span>
              <p key={cupons[indiceCupom % cupons.length].codigo}
                className="min-w-0 flex-1 text-xs font-medium leading-5 animate-surgir sm:text-sm">
                Hoje tem cupom de desconto! Use{" "}
                <strong className="font-mono font-extrabold">{cupons[indiceCupom % cupons.length].codigo}</strong>
                {" "}e ganhe{" "}
                <strong>{textoBeneficio(cupons[indiceCupom % cupons.length])}</strong>
                {Number(cupons[indiceCupom % cupons.length].pedido_minimo) > 0 &&
                  ` em pedidos acima de ${brl(Number(cupons[indiceCupom % cupons.length].pedido_minimo))}`}
              </p>
              <button type="button" aria-label="Copiar código"
                onClick={() => void copiarCupom(cupons[indiceCupom % cupons.length].codigo)}
                className="flex h-9 shrink-0 items-center gap-1 rounded-lg bg-white/20 px-2 text-xs font-bold hover:bg-white/30 sm:px-3">
                <Copy className="size-3.5" />
                <span>{codigoCopiado === cupons[indiceCupom % cupons.length].codigo ? "Copiado" : "Copiar"}</span>
              </button>
              <button type="button" onClick={() => {
                avisosFechados.add(chaveAviso);
                try { sessionStorage.setItem(chaveAviso, "fechado"); }
                catch { setRetornoCopia("O aviso foi fechado nesta página."); }
                ouvintesAviso.forEach((ouvinte) => ouvinte());
              }} aria-label="Fechar aviso de cupom"
                className="flex size-8 shrink-0 items-center justify-center rounded-full hover:bg-white/20">
                <X className="size-4" />
              </button>
            </div>
          )}
          {retornoCopia && <p role="status" className="sr-only">{retornoCopia}</p>}
          {erroStatus && <p role="alert" className="m-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{erroStatus}</p>}
          <Cabecalho empresa={empresa} statusLoja={statusLoja} abrirInfo={() => setInfo(true)} selo={pontos && (
            <div className="absolute right-2 top-2 z-[2] flex flex-col items-end gap-2">
              <button type="button" onClick={() => setVerPontos(!verPontos)} aria-expanded={verPontos}
                className="flex h-10 items-center gap-1.5 rounded-full bg-white px-3 text-sm font-bold shadow-md ring-1 ring-neutral-200">
                <Star className="size-4 fill-amber-400 text-amber-500" /> {pontos.saldo} pontos
              </button>
              {verPontos && (
                <p role="status" className="w-60 rounded-2xl bg-white p-3 text-sm shadow-lg ring-1 ring-neutral-200">
                  A cada {pontos.pontos_resgate} pontos você ganha {brl(pontos.valor_resgate)} de desconto.{" "}
                  {pontos.saldo >= pontos.pontos_resgate
                    ? <b className="text-emerald-700">Você já pode trocar {brl(Math.floor(pontos.saldo / pontos.pontos_resgate) * pontos.valor_resgate)} no próximo pedido!</b>
                    : `Faltam ${pontos.pontos_resgate - pontos.saldo} pontos para a próxima troca.`}
                </p>
              )}
            </div>
          )} />
          <BarraCategorias categorias={comItens} busca={busca} setBusca={setBusca} />

          {busca !== null && termo ? (
            <section className="px-4 pt-6">
              <h2 className="mb-3 text-lg font-bold">{encontrados.length} resultado{encontrados.length === 1 ? "" : "s"}</h2>
              <ul className="grid gap-3 md:grid-cols-2">{encontrados.map((i) => <li key={i.id}>{card(i)}</li>)}</ul>
            </section>
          ) : (
            <>
              {ultimo && ultimo.linhas?.length > 0 && podePedir && (
                <UltimoPedidoCard ultimo={ultimo} porId={porId} repetir={repetir} />
              )}
              {destaques.length > 0 && (
                <section className="pt-6" aria-labelledby="destaques-titulo">
                  <h2 id="destaques-titulo" className="mb-3 flex items-center gap-2 px-4 text-lg font-bold">
                    <Star className="size-5 fill-amber-400 text-amber-500" /> Destaques
                  </h2>
                  <ul className="flex snap-x gap-3 overflow-x-auto px-4 pb-2 [scrollbar-width:none] md:grid md:grid-cols-4 md:overflow-visible">
                    {destaques.map((i) => (
                      <li key={i.id} className="w-40 shrink-0 snap-start md:w-auto">
                        <button onClick={() => setItemAberto(i)}
                          className="flex h-full w-full flex-col overflow-hidden rounded-2xl border border-neutral-200 text-left transition hover:shadow-sm active:scale-[0.99]">
                          {i.foto_url
                            ? <img src={i.foto_url} alt="" loading="lazy" className="aspect-square w-full object-cover" />
                            : <span className="flex aspect-square w-full items-center justify-center bg-(--cor)/10 text-3xl font-bold text-(--cor)">{i.nome[0]}</span>}
                          <span className="flex flex-1 flex-col p-3">
                            <span className="line-clamp-2 text-sm font-semibold">{i.nome}</span>
                            <span className="mt-auto pt-1 font-bold">{brl(i.preco)}</span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {comItens.map((c) => (
                <section key={c.id} id={`c-${c.id}`} data-categoria={c.id} className="scroll-mt-20 px-4 pt-6">
                  <h2 className="mb-3 text-lg font-bold">{c.nome}</h2>
                  <ul className="grid gap-3 md:grid-cols-2">
                    {itens.filter((i) => i.categoria_id === c.id).map((i) => <li key={i.id}>{card(i)}</li>)}
                  </ul>
                </section>
              ))}
              {!comItens.length && <p className="p-8 text-center text-neutral-500">Cardápio em preparação. Volte em breve!</p>}
            </>
          )}
          <RodapeLegal />
        </main>
      )}

      {!aberto && qtd > 0 && podePedir && (
        <div className="fixed inset-x-0 bottom-0 z-20 p-3 pb-[max(env(safe-area-inset-bottom),0.75rem)]">
          <button onClick={() => { setAberto(true); scrollTo(0, 0); }}
            className="animate-surgir mx-auto flex h-14 w-full max-w-2xl items-center gap-3 rounded-2xl bg-(--cor) px-5 font-semibold text-(--cor-texto) shadow-xl">
            <ShoppingBag className="size-5" />
            <span>Ver carrinho</span>
            <span className="opacity-80">· {qtd} {qtd === 1 ? "item" : "itens"}</span>
            <span className="ml-auto">{brl(subtotal)}</span>
          </button>
        </div>
      )}

      {itemAberto && (
        <ItemSheet key={itemAberto.id} item={itemAberto} podePedir={podePedir} fechar={() => setItemAberto(null)}
          adicionais={itemAberto.grupo_adicional_id ? adicionais.filter((a) => a.grupo_id === itemAberto.grupo_adicional_id) : []}
          adicionar={(q, obs, ponto, extras) => setLinhas(adicionarCom(linhas, itemAberto.id, q, obs, ponto, extras))} />
      )}
      {info && <InfoModal empresa={empresa} bairros={bairros} fechar={() => setInfo(false)} />}
    </div>
  );

  async function copiarCupom(codigo: string) {
    setCupomInicial(codigo);
    setCodigoCopiado("");
    if (!navigator.clipboard?.writeText) {
      setRetornoCopia("Não foi possível copiar o código. Ele será preenchido no checkout.");
      return;
    }
    try {
      await navigator.clipboard.writeText(codigo);
      setCodigoCopiado(codigo);
      setRetornoCopia(`Código ${codigo} copiado e será preenchido no checkout.`);
    } catch {
      setRetornoCopia(`Não foi possível copiar o código ${codigo}. Ele será preenchido no checkout.`);
    }
  }
}

function textoBeneficio(cupom: CupomCardapio) {
  if (cupom.tipo === "frete_gratis") return "frete grátis (só entrega)";
  if (cupom.tipo === "percentual") return `${Number(cupom.valor)}% de desconto`;
  return `${brl(Number(cupom.valor))} de desconto`;
}

function Cabecalho({ empresa, statusLoja, abrirInfo, selo }: {
  empresa: EmpresaPublica; statusLoja: StatusLoja; abrirInfo: () => void; selo?: React.ReactNode;
}) {
  return (
    <header className="p-3 sm:p-4">
      <div className="relative aspect-[5/2] rounded-2xl sm:aspect-[4/1]"
        style={empresa.capa_url ? undefined : { background: "linear-gradient(135deg, var(--cor), color-mix(in srgb, var(--cor) 55%, black))" }}>
        {empresa.capa_url && <img src={empresa.capa_url} alt="" className="size-full rounded-2xl object-cover" />}
        {selo}
      </div>
      <div className="flex items-end gap-3 px-2">
        <div className="relative z-[1] -mt-10 flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-white text-3xl font-bold text-(--cor) shadow-md ring-4 ring-white sm:size-24">
          {empresa.logo_url ? <img src={empresa.logo_url} alt="" className="size-full object-cover" /> : empresa.nome[0]}
        </div>
        <div className="ml-auto flex gap-2 pt-3">
          {empresa.whatsapp && (
            <a href={`https://wa.me/${empresa.whatsapp}`} target="_blank" rel="noopener noreferrer" aria-label="Falar no WhatsApp"
              className="flex h-10 items-center gap-1.5 rounded-full border border-neutral-200 px-3 text-sm font-medium text-emerald-700 hover:bg-emerald-50">
              <MessageCircle className="size-5" /><span className="hidden sm:inline">WhatsApp</span>
            </a>
          )}
          <button onClick={abrirInfo}
            className="flex h-10 items-center gap-1.5 rounded-full border border-neutral-200 px-3 text-sm font-medium hover:bg-neutral-50">
            <Info className="size-5" /> Informações
          </button>
        </div>
      </div>
      <div className="px-2 pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-bold">{empresa.nome}</h1>
          <span className={`rounded-full px-2.5 py-0.5 text-sm font-semibold ${statusLoja.aberto ? "bg-emerald-100 text-emerald-800" : "bg-neutral-200 text-neutral-700"}`}>
            {statusLoja.aberto ? "Aberto" : "Fechado"}
          </span>
        </div>
        {empresa.descricao && <p className="mt-1 line-clamp-2 text-sm text-neutral-600">{empresa.descricao}</p>}
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-neutral-600">
          {empresa.horario_texto && <span className="flex items-center gap-1"><Clock className="size-4" /> {empresa.horario_texto}</span>}
          {empresa.aceita_entrega && (
            <span className="flex items-center gap-1"><Bike className="size-4" /> Entrega
              {textoTempo(empresa.tempo_entrega_min, empresa.tempo_entrega_max) && ` · ${textoTempo(empresa.tempo_entrega_min, empresa.tempo_entrega_max)}`}
            </span>
          )}
          {empresa.aceita_retirada && (
            <span className="flex items-center gap-1"><Store className="size-4" /> Retirada
              {textoTempo(empresa.tempo_retirada) && ` · ${textoTempo(empresa.tempo_retirada)}`}
            </span>
          )}
        </div>
        {!statusLoja.aberto && (
          <p className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
            Estamos fechados no momento. Você pode ver o cardápio, mas não fazer pedidos.
          </p>
        )}
      </div>
    </header>
  );
}

function InfoModal({ empresa, bairros, fechar }: { empresa: EmpresaPublica; bairros: BairroPublico[]; fechar: () => void }) {
  const bloco = "space-y-1 border-b border-neutral-200 py-4 last:border-0";
  return (
    <Modal titulo={empresa.nome} fechar={fechar}>
      <div className="px-5">
        {empresa.descricao && <p className="border-b border-neutral-200 py-4 text-neutral-700">{empresa.descricao}</p>}
        {empresa.endereco && (
          <div className={bloco}>
            <h3 className="flex items-center gap-2 font-semibold"><MapPin className="size-4" /> Endereço</h3>
            <p className="text-neutral-700">{empresa.endereco}</p>
          </div>
        )}
        {temHorarios(empresa.horarios) ? (
          <div className={bloco}>
            <h3 className="flex items-center gap-2 font-semibold"><Clock className="size-4" /> Horário</h3>
            <dl className="divide-y divide-neutral-100 text-sm">
              {DIAS.map(([d, nome]) => {
                const h = empresa.horarios?.[d];
                return (
                  <div key={d} className="flex justify-between py-1.5">
                    <dt>{nome}</dt>
                    <dd className={h?.length ? "text-right tabular-nums" : "text-neutral-500"}>{textoDia(h)}</dd>
                  </div>
                );
              })}
            </dl>
          </div>
        ) : empresa.horario_texto && (
          <div className={bloco}>
            <h3 className="flex items-center gap-2 font-semibold"><Clock className="size-4" /> Horário</h3>
            <p className="whitespace-pre-line text-neutral-700">{empresa.horario_texto}</p>
          </div>
        )}
        {(textoTempo(empresa.tempo_entrega_min, empresa.tempo_entrega_max) || textoTempo(empresa.tempo_retirada)) && (
          <div className={bloco}>
            <h3 className="flex items-center gap-2 font-semibold"><Timer className="size-4" /> Tempo estimado</h3>
            {empresa.aceita_entrega && textoTempo(empresa.tempo_entrega_min, empresa.tempo_entrega_max) && (
              <p className="text-neutral-700">Entrega: {textoTempo(empresa.tempo_entrega_min, empresa.tempo_entrega_max)}</p>
            )}
            {empresa.aceita_retirada && textoTempo(empresa.tempo_retirada) && (
              <p className="text-neutral-700">Retirada: {textoTempo(empresa.tempo_retirada)}</p>
            )}
          </div>
        )}
        <div className={bloco}>
          <h3 className="flex items-center gap-2 font-semibold"><CreditCard className="size-4" /> Formas de pagamento</h3>
          <p className="text-neutral-700">{(empresa.formas_pagamento ?? []).map((f) => FORMAS[f]).join(" · ")}</p>
        </div>
        {empresa.aceita_entrega && bairros.length > 0 && (
          <div className={bloco}>
            <h3 className="flex items-center gap-2 font-semibold"><Bike className="size-4" /> Bairros atendidos</h3>
            <ul className="divide-y divide-neutral-100 text-sm">
              {bairros.map((b) => (
                <li key={b.id} className="flex justify-between gap-2 py-2">
                  <span>{b.nome}</span>
                  <span className="text-right text-neutral-600">
                    {b.taxa === 0 ? "Grátis" : brl(b.taxa)}
                    {b.pedido_minimo > 0 && <span className="block text-xs">mín. {brl(b.pedido_minimo)}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Modal>
  );
}

// Barra fixa: menu de categorias, chips com a ativa destacada ao rolar, e busca.
function BarraCategorias({ categorias, busca, setBusca }: {
  categorias: CategoriaPublica[]; busca: string | null; setBusca: (b: string | null) => void;
}) {
  const [ativa, setAtiva] = useState<string | undefined>(categorias[0]?.id);
  const [menu, setMenu] = useState(false);
  const nav = useRef<HTMLElement>(null);
  const travado = useRef(false);

  useEffect(() => {
    let quadro = 0;
    const calcular = () => {
      quadro = 0;
      if (travado.current) return; // rolagem suave vinda de um clique no chip
      const secoes = [...document.querySelectorAll<HTMLElement>("[data-categoria]")];
      // No fim da página as últimas categorias nunca chegam ao topo: ativa a última.
      const noFim = innerHeight + scrollY >= document.documentElement.scrollHeight - 4;
      const atual = noFim ? secoes.at(-1) : (secoes.filter((s) => s.getBoundingClientRect().top <= 100).at(-1) ?? secoes[0]);
      if (atual) setAtiva(atual.dataset.categoria);
    };
    const aoRolar = () => { if (!quadro) quadro = requestAnimationFrame(calcular); };
    addEventListener("scroll", aoRolar, { passive: true });
    return () => {
      removeEventListener("scroll", aoRolar);
      cancelAnimationFrame(quadro);
    };
  }, [categorias]);

  useEffect(() => {
    const chip = nav.current?.querySelector<HTMLElement>(`[data-chip="${ativa}"]`);
    if (chip && nav.current) {
      nav.current.scrollTo({ left: chip.offsetLeft - nav.current.clientWidth / 2 + chip.clientWidth / 2, behavior: "smooth" });
    }
  }, [ativa]);

  function escolher(id: string) {
    setAtiva(id);
    travado.current = true;
    setTimeout(() => { travado.current = false; }, 900);
    irPara(id);
  }

  const iconeBtn = "flex size-10 shrink-0 items-center justify-center rounded-full bg-neutral-100 text-neutral-700";

  return (
    <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-neutral-200 bg-white/95 px-3 py-2.5 backdrop-blur">
      {busca !== null ? (
        <>
          <label className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-neutral-400" />
            <input autoFocus type="search" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar no cardápio"
              aria-label="Buscar no cardápio"
              className="h-10 w-full rounded-full bg-neutral-100 pr-3 pl-10 text-base outline-none focus:ring-2 focus:ring-(--cor)/40" />
          </label>
          <button onClick={() => setBusca(null)} aria-label="Fechar busca" className={iconeBtn}><X className="size-5" /></button>
        </>
      ) : (
        <>
          {categorias.length > 1 && (
            <button onClick={() => setMenu(true)} aria-label="Todas as categorias" className={iconeBtn}><List className="size-5" /></button>
          )}
          <nav ref={nav} aria-label="Categorias" className="flex min-w-0 flex-1 gap-2 overflow-x-auto [scrollbar-width:none]">
            {categorias.map((c) => (
              <a key={c.id} href={`#c-${c.id}`} data-chip={c.id} aria-current={c.id === ativa ? "true" : undefined}
                onClick={(e) => { e.preventDefault(); escolher(c.id); }}
                className={`shrink-0 rounded-full px-4 py-2 text-sm font-medium transition-colors ${
                  c.id === ativa ? "bg-(--cor) text-(--cor-texto)" : "bg-neutral-100 text-neutral-700"}`}>
                {c.nome}
              </a>
            ))}
          </nav>
          <button onClick={() => setBusca("")} aria-label="Buscar no cardápio" className={iconeBtn}><Search className="size-5" /></button>
        </>
      )}

      {menu && (
        <Modal titulo="Categorias" fechar={() => setMenu(false)}>
          <ul className="p-2">
            {categorias.map((c) => (
              <li key={c.id}>
                <button onClick={() => { setMenu(false); setTimeout(() => escolher(c.id), 50); }}
                  className={`flex h-12 w-full items-center rounded-xl px-4 text-left font-medium hover:bg-neutral-100 ${c.id === ativa ? "text-(--cor)" : ""}`}>
                  {c.nome}
                </button>
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </div>
  );
}

function UltimoPedidoCard({ ultimo, porId, repetir }: {
  ultimo: UltimoPedido; porId: Map<string, ItemPublico>; repetir: () => void;
}) {
  const disponiveis = ultimo.linhas.filter((l) => porId.has(l.item_id));
  const faltam = ultimo.linhas.length - disponiveis.length;
  return (
    <section className="mx-4 mt-6 rounded-2xl border border-(--cor)/30 bg-(--cor)/5 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-bold">Seu último pedido</h2>
          <p className="text-xs text-neutral-500">{new Date(ultimo.em).toLocaleDateString("pt-BR", { day: "2-digit", month: "short" })}</p>
        </div>
        <button onClick={repetir} disabled={!disponiveis.length}
          className="flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-(--cor) px-4 text-sm font-semibold text-(--cor-texto) disabled:opacity-50">
          <RotateCcw className="size-4" /> Repetir pedido
        </button>
      </div>
      <p className="mt-2 line-clamp-2 text-sm text-neutral-700">
        {disponiveis.map((l) => `${l.quantidade}x ${porId.get(l.item_id)!.nome}`).join(", ")}
      </p>
      {faltam > 0 && <p className="mt-1 text-xs text-neutral-500">{faltam} item(ns) não está(ão) disponível(is) hoje.</p>}
    </section>
  );
}

function CardItem({ item, qtd, abrir }: { item: ItemPublico; qtd: number; abrir: () => void }) {
  const conteudo = (
    <>
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="font-semibold">{item.nome}</p>
        {item.descricao && <p className="mt-0.5 line-clamp-2 text-sm text-neutral-500">{item.descricao}</p>}
        <div className="mt-auto flex flex-wrap items-center gap-2 pt-2">
          <span className="font-bold">{brl(item.preco)}</span>
          {!item.disponivel && <span className="rounded-full bg-neutral-200 px-2 py-0.5 text-xs font-semibold text-neutral-600">Esgotado</span>}
          {qtd > 0 && <span className="rounded-full bg-(--cor) px-2 py-0.5 text-xs font-semibold text-(--cor-texto)">{qtd} no carrinho</span>}
        </div>
      </div>
      {item.foto_url && (
        <img src={item.foto_url} alt="" loading="lazy" className="aspect-square size-24 shrink-0 rounded-xl object-cover sm:size-28" />
      )}
    </>
  );
  const base = `flex h-full w-full gap-3 rounded-2xl border border-neutral-200 text-left ${item.foto_url ? "p-3" : "px-4 py-3"}`;
  return item.disponivel ? (
    <button onClick={abrir} className={`${base} transition hover:border-neutral-300 hover:shadow-sm active:scale-[0.99]`}>{conteudo}</button>
  ) : (
    <div className={`${base} opacity-60 grayscale`} aria-disabled="true">{conteudo}</div>
  );
}
