"use client";

import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import {
  Ban, Check, CheckCheck, Clock, Eye, MessageCircle, MoreVertical, Plus, Printer, Search, Volume2, VolumeX, Wallet, Wifi, WifiOff,
} from "lucide-react";
import { Modal } from "@/components/modal";
import { EscolhaPagamento } from "@/components/pagamento";
import { toast } from "@/components/toast";
import { useArmazenado } from "@/lib/armazenado";
import { comandasPedidoAceito, type ConfigImpressao, cuponsPedido, ORIGEM, type PedidoBalcao, SELECT_PEDIDO } from "@/lib/cupom";
import { diaOperacional, inicioDiaOperacional } from "@/lib/horarios";
import { imprimir } from "@/lib/impressao";
import { createClient } from "@/lib/supabase/client";
import { linkWhatsApp } from "@/lib/telefone";
import { brl, FORMAS, type FormaPagamento, rotuloDesconto, type StatusPedido } from "@/lib/tipos";
import { AbrirCaixa, useCaixaAberto } from "./caixa-aberto";
import { Comandas } from "./comandas";
import { DetalhePedido } from "./detalhe-pedido";
import { NovoPedido } from "./novo-pedido";

const supabase = createClient();

export type Equipe = { empresa_id: string; nome: string; formas: FormaPagamento[]; config: ConfigImpressao | null; virada: string };
type Aba = "retirada" | "entrega" | "mesa";

const ABAS: [Aba, string][] = [["retirada", "Balcão"], ["entrega", "Delivery"], ["mesa", "Mesas"]];
const ATIVOS: StatusPedido[] = ["novo", "aguardando_aceite", "preparo", "pronto", "saiu"];
const ROTULO_STATUS: Record<StatusPedido, string> = {
  novo: "Novo", aguardando_aceite: "Aguardando aceite", preparo: "Em preparo", pronto: "Pronto",
  saiu: "Saiu p/ entrega", entregue: "Entregue", cancelado: "Cancelado",
};
const COR_STATUS: Record<StatusPedido, string> = {
  novo: "bg-rose-600 text-white",
  aguardando_aceite: "bg-amber-500 text-black",
  preparo: "bg-amber-400 text-black",
  pronto: "bg-emerald-600 text-white",
  saiu: "bg-sky-600 text-white",
  entregue: "bg-neutral-200 text-neutral-700 dark:bg-neutral-700 dark:text-neutral-200",
  cancelado: "bg-neutral-200 text-neutral-500",
};
const COR_ORIGEM: Record<PedidoBalcao["origem"], string> = {
  web: "border-sky-600 text-sky-700 dark:text-sky-300",
  garcom: "border-violet-600 text-violet-700 dark:text-violet-300",
  balcao: "border-amber-600 text-amber-700 dark:text-amber-300",
};

// Relógio que avança a cada 30s (fora do render: cacheComponents proíbe Date.now() no prerender).
let agoraAtual = 0;
function assinarRelogio(avisar: () => void) {
  agoraAtual = Date.now();
  const t = setInterval(() => { agoraAtual = Date.now(); avisar(); }, 30_000);
  return () => clearInterval(t);
}
const useAgora = () => useSyncExternalStore(assinarRelogio, () => agoraAtual, () => 0);

const buscarPedido = async (id: string) =>
  supabase.from("pedidos").select(SELECT_PEDIDO).eq("id", id).maybeSingle().then(({ data, error }) => {
    if (error) {
      toast.erro(error.message);
      return null;
    }
    if (!data) return null;
    const pedido = data as unknown as PedidoBalcao;
    return { ...pedido, status: pedido.aceite_pendente ? "aguardando_aceite" : pedido.status };
  });
const normalizar = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
// Início do dia de trabalho (vira às empresas.virada_dia): pedido de 01:00 de domingo conta no sábado.
const inicioDoDia = (agora: number, virada: string) => inicioDiaOperacional(diaOperacional(new Date(agora), virada), virada);

export function Pedidos({ equipe, visivel }: { equipe: Equipe; visivel: boolean }) {
  const [pedidos, setPedidos] = useState<PedidoBalcao[]>([]);
  const [carregado, setCarregado] = useState(false);
  const [online, setOnline] = useState(false);
  const [aba, setAba] = useState<Aba>("retirada");
  const [soAbertos, setSoAbertos] = useState(false);
  const [busca, setBusca] = useState("");
  const [versaoMesas, setVersaoMesas] = useState(0);
  // Preferência por aparelho (ligada por padrão); "desbloqueado" = o navegador já deixa tocar (exige um gesto do usuário).
  const [somLigado, setSomLigado] = useArmazenado("balcao:som", true);
  const [notificacaoPedida, setNotificacaoPedida] = useArmazenado("balcao:notificacao-pedida", false);
  const [desbloqueado, setDesbloqueado] = useState(false);
  const [alertaTitulo, setAlertaTitulo] = useState(false);
  const [novo, setNovo] = useState(false);
  const [detalhe, setDetalhe] = useState<PedidoBalcao | null>(null);
  const [recusando, setRecusando] = useState<PedidoBalcao | null>(null);
  const [motivoRecusa, setMotivoRecusa] = useState("");
  const [aceitandoId, setAceitandoId] = useState<string | null>(null);
  const [recusandoId, setRecusandoId] = useState<string | null>(null);
  const [pagando, setPagando] = useState<{ p: PedidoBalcao; finalizar: boolean } | null>(null);
  const [auto, setAuto] = useArmazenado("balcao:impressao-automatica", true);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioSourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const agora = useAgora();
  const pendentes = pedidos.filter((p) => p.status === "aguardando_aceite");
  const haPendente = pendentes.length > 0;

  function obterAudio() {
    const player = audioRef.current ?? new Audio("/sounds/novo-pedido.mp3");
    audioRef.current = player;
    player.loop = true;
    const contexto = audioContextRef.current ?? new AudioContext();
    audioContextRef.current = contexto;
    if (!audioSourceRef.current) {
      audioSourceRef.current = contexto.createMediaElementSource(player);
      audioSourceRef.current.connect(contexto.destination);
    }
    return { player, contexto };
  }

  const desbloqueando = useRef(false);
  const bloqueadoNoToque = useRef(false);
  const precisaDesbloquear = somLigado && !desbloqueado;

  // Roda dentro do gesto (toque, clique ou tecla): libera o AudioContext e "abençoa" o <audio> com um play mudo (iOS).
  const desbloquear = useEffectEvent(async () => {
    if (desbloqueando.current) return;
    desbloqueando.current = true;
    try {
      if (!notificacaoPedida && typeof Notification !== "undefined" && Notification.permission === "default") {
        setNotificacaoPedida(true);
        void Notification.requestPermission().catch(() => {});
      }
      const { player, contexto } = obterAudio();
      player.muted = true;
      const tocou = player.play().then(() => { player.pause(); player.currentTime = 0; }).catch(() => {});
      // Sem gesto válido o resume() pode nunca resolver: espera no máximo 1s e confere o estado.
      await Promise.race([contexto.resume(), new Promise((r) => setTimeout(r, 1000))]);
      await tocou;
      player.muted = false;
      if (contexto.state === "running") {
        setDesbloqueado(true);
        setAlertaTitulo(false);
      }
    } catch (erro) {
      console.error("Falha ao desbloquear o som de pedidos:", erro);
    } finally {
      desbloqueando.current = false;
    }
  });

  // Primeira interação em qualquer lugar do painel desbloqueia o áudio. Sai assim que desbloquear.
  useEffect(() => {
    if (!precisaDesbloquear) return;
    const eventos = ["pointerdown", "keydown", "touchend"] as const;
    const aoInteragir = () => void desbloquear();
    eventos.forEach((e) => document.addEventListener(e, aoInteragir, { capture: true }));
    // Já houve gesto nesta aba (ex.: veio do login): tenta sem esperar outro.
    const jaAtivo = navigator.userActivation?.hasBeenActive ? setTimeout(aoInteragir, 0) : undefined;
    return () => {
      clearTimeout(jaAtivo);
      eventos.forEach((e) => document.removeEventListener(e, aoInteragir, { capture: true }));
    };
  }, [precisaDesbloquear]);

  useEffect(() => {
    const player = audioRef.current;
    if (!player) return;
    if (!somLigado || !desbloqueado || !haPendente) {
      player.pause();
      if (Number.isFinite(player.duration)) player.currentTime = 0;
      return;
    }
    player.play().catch((erro: unknown) => {
      // Navegador voltou a bloquear: mostra o aviso de novo, sem mexer na preferência.
      console.error("Falha ao tocar o alerta de pedido:", erro);
      setDesbloqueado(false);
    });
  }, [somLigado, desbloqueado, haPendente]);

  // Pedido novo com o som bloqueado: título da aba piscando até o som ser liberado.
  const piscar = alertaTitulo && precisaDesbloquear;
  useEffect(() => {
    if (!piscar) return;
    const original = document.title;
    let alterna = false;
    const t = setInterval(() => {
      alterna = !alterna;
      document.title = alterna ? "🔔 Novo pedido!" : original;
    }, 1000);
    return () => { clearInterval(t); document.title = original; };
  }, [piscar]);

  function avisarBloqueado(p: PedidoBalcao) {
    setAlertaTitulo(true);
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    try {
      new Notification("🔔 Novo pedido!", { body: `Pedido #${p.numero} · toque no painel para ativar o som`, tag: "novo-pedido" });
    } catch {} // Android exige service worker para Notification: fica só o título piscando.
  }

  // O banco decide qual painel pode imprimir; o mesmo campo trava as duas comandas.
  async function imprimirSeNinguem(p: PedidoBalcao, aposAceite = false) {
    const quando = new Date().toISOString();
    const { data, error } = await supabase.from("pedidos").update({ impresso_em: quando })
      .eq("id", p.id).is("impresso_em", null).select("id");
    if (error) return toast.erro(error.message);
    if (!data?.length) return;
    const comandas = aposAceite
      ? comandasPedidoAceito(equipe.nome, p, equipe.config)
      : cuponsPedido(equipe.nome, p, equipe.config);
    comandas.forEach((html) => imprimir(html));
    guardar({ ...p, impresso_em: quando });
  }

  function guardar(p: PedidoBalcao) {
    setPedidos((lista) =>
      p.status === "cancelado" ? lista.filter((x) => x.id !== p.id) : [...lista.filter((x) => x.id !== p.id), p],
    );
  }

  const receber = useEffectEvent((p: PedidoBalcao, chegou: boolean) => {
    guardar(p);
    if (p.comanda_id) setVersaoMesas((v) => v + 1);
    if (chegou) toast.ok(p.status === "aguardando_aceite"
      ? `Novo pedido #${p.numero} aguardando aceite`
      : `Novo pedido #${p.numero}`);
    if (chegou && precisaDesbloquear) avisarBloqueado(p);
    if (p.status === "preparo" && p.aceito_em && !p.impresso_em) imprimirSeNinguem(p, true);
    else if (auto && p.status === "novo" && !p.impresso_em) imprimirSeNinguem(p);
  });

  // Refaz o fetch completo (ao conectar e a cada reconexão) para não perder nada que chegou offline.
  const recarregar = useEffectEvent(async () => {
    const desde = inicioDoDia(Date.now(), equipe.virada).toISOString();
    const { data, error } = await supabase.from("pedidos").select(SELECT_PEDIDO)
      .eq("empresa_id", equipe.empresa_id).neq("status", "cancelado")
      .or(`aceite_pendente.eq.true,status.in.(novo,preparo,pronto,saiu),created_at.gte.${desde}`)
      .order("created_at");
    if (error) return toast.erro(error.message);
    const lista = (data as unknown as PedidoBalcao[])
      .map((p) => ({ ...p, status: p.aceite_pendente ? "aguardando_aceite" : p.status }));
    setPedidos(lista);
    setCarregado(true);
    setVersaoMesas((v) => v + 1);
    lista.filter((p) => p.status === "preparo" && p.aceito_em && !p.impresso_em)
      .forEach((p) => imprimirSeNinguem(p, true));
    if (auto) lista.filter((p) => p.status === "novo" && !p.impresso_em).forEach((p) => imprimirSeNinguem(p));
  });

  const empresaId = equipe.empresa_id;
  useEffect(() => {
    let vivo = true;
    let canal: RealtimeChannel | null = null;
    let retry: ReturnType<typeof setTimeout>;

    const conectar = () => {
      const c = supabase
        .channel(`painel-${empresaId}-${Date.now()}`)
        .on("postgres_changes",
          { event: "*", schema: "public", table: "pedidos", filter: `empresa_id=eq.${empresaId}` },
          (payload) => {
            const id = (payload.new as { id?: string }).id;
            if (!id) return;
            const chegou = payload.eventType === "INSERT";
            // Não usa o payload: no INSERT o pedido ainda está com total 0 e sem itens.
            buscarPedido(id).then((p) => p && receber(p, chegou));
          })
        .subscribe((status) => {
          if (!vivo || canal !== c) return;
          if (status === "SUBSCRIBED") {
            setOnline(true);
            recarregar();
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            setOnline(false);
            canal = null;
            supabase.removeChannel(c);
            clearTimeout(retry);
            retry = setTimeout(conectar, 3000);
          }
        });
      canal = c;
    };
    conectar();

    return () => {
      vivo = false;
      clearTimeout(retry);
      if (canal) supabase.removeChannel(canal);
    };
  }, [empresaId]);

  async function mudarStatus(p: PedidoBalcao, status: StatusPedido) {
    // Não pago (mesa paga no fechamento da comanda): oferece receber junto ou finalizar sem receber.
    if (status === "entregue" && !p.pago && !p.fiado && p.tipo !== "mesa") return setPagando({ p, finalizar: true });
    const { error } = await supabase.from("pedidos").update({ status }).eq("id", p.id);
    if (error) return toast.erro(error.message);
    guardar({ ...p, status });
  }

  async function aceitar(p: PedidoBalcao) {
    setAceitandoId(p.id);
    try {
      const { data, error } = await supabase.rpc("aceitar_pedido", { p_id: p.id });
      if (error) return toast.erro(error.message);
      if (!data) {
        const atualizado = await buscarPedido(p.id);
        if (atualizado) {
          guardar(atualizado);
          if (atualizado.status === "cancelado" && atualizado.cancelamento_motivo) {
            toast.erro(`Pedido #${p.numero} recusado: ${atualizado.cancelamento_motivo}`);
          } else {
            toast.ok(`O pedido #${p.numero} já foi processado em outro painel`);
          }
        }
        return;
      }
      const atualizado = await buscarPedido(p.id);
      if (atualizado) {
        guardar(atualizado);
        if (atualizado.aceito_em && !atualizado.impresso_em) imprimirSeNinguem(atualizado, true);
      }
      toast.ok(`Pedido #${p.numero} aceito e enviado para preparo`);
    } finally {
      setAceitandoId(null);
    }
  }

  async function confirmarRecusa() {
    if (!recusando) return;
    const p = recusando;
    setRecusandoId(p.id);
    try {
      const { data, error } = await supabase.rpc("recusar_pedido", {
        p_id: p.id,
        p_motivo: motivoRecusa,
      });
      if (error) return toast.erro(error.message);
      if (!data) {
        toast.ok(`O pedido #${p.numero} já foi processado em outro painel`);
        setRecusando(null);
        return;
      }
      const atualizado = await buscarPedido(p.id);
      if (atualizado) guardar(atualizado);
      setRecusando(null);
      toast.ok(`Pedido #${p.numero} recusado`);
    } finally {
      setRecusandoId(null);
    }
  }

  async function cancelar(p: PedidoBalcao) {
    if (!confirm(`Cancelar o pedido #${p.numero}?`)) return;
    const { error } = await supabase.rpc("cancelar_pedido", { p_id: p.id });
    if (error) return toast.erro(error.message);
    guardar({ ...p, status: "cancelado" });
    if (p.comanda_id) setVersaoMesas((v) => v + 1);
    toast.ok(`Pedido #${p.numero} cancelado`);
  }

  async function finalizarProntos(lista: PedidoBalcao[]) {
    const naoPagos = lista.filter((p) => !p.pago).length;
    const msg = naoPagos
      ? `Finalizar ${lista.length} pedido(s)? ${naoPagos} não está(ão) pago(s).`
      : `Finalizar ${lista.length} pedido(s) pronto(s)?`;
    if (!confirm(msg)) return;
    const { error } = await supabase.from("pedidos").update({ status: "entregue" }).in("id", lista.map((p) => p.id));
    if (error) return toast.erro(error.message);
    lista.forEach((p) => guardar({ ...p, status: "entregue" }));
    toast.ok(`${lista.length} pedido(s) finalizado(s)`);
  }

  const hoje = inicioDoDia(agora, equipe.virada).getTime();
  const totalDia = pedidos
    .filter((p) => p.status !== "aguardando_aceite" && Date.parse(p.created_at) >= hoje)
    .reduce((s, p) => s + Number(p.total), 0);
  const ativosPor = (t: Aba) => pedidos.filter((p) => p.tipo === t && ATIVOS.includes(p.status)).length;
  const termo = normalizar(busca.trim().replace(/^#/, ""));
  const lista = pedidos
    .filter((p) => p.status !== "aguardando_aceite")
    .filter((p) => p.tipo === aba)
    // "Em aberto" junta todos os status ativos: mudar de novo → preparo → pronto não tira o pedido da lista.
    .filter((p) => !soAbertos || ATIVOS.includes(p.status))
    .filter((p) => !termo || String(p.numero) === termo || normalizar(p.cliente_nome ?? "").includes(termo))
    // Mais recente sempre em cima; mudar o status não muda a posição.
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const prontos = pedidos.filter((p) => p.tipo === aba && (p.status === "pronto" || p.status === "saiu"));

  return (
    <>
    {/* Fora da seção: aparece em qualquer tela do painel enquanto o navegador bloquear o som. */}
    {precisaDesbloquear && (
      <p role="alert" className="flex items-center justify-center gap-2 bg-amber-400 px-4 py-3 text-center text-sm font-bold text-amber-950">
        <Volume2 className="size-5 shrink-0 animate-pulse" /> Toque em qualquer lugar para ativar o som dos pedidos
      </p>
    )}
    <section hidden={!visivel} className="flex min-h-full flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-neutral-200 bg-white px-4 py-3 lg:px-6 dark:border-neutral-800 dark:bg-neutral-900">
        <div className="mr-auto">
          <h1 className="text-xl font-bold">Pedidos</h1>
          <p className="text-sm text-neutral-500 dark:text-neutral-400">Hoje: <b className="text-neutral-900 dark:text-white">{brl(totalDia)}</b></p>
        </div>
        <span className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-semibold ${
          online ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : "animate-pulse bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300"}`}>
          {online ? <Wifi className="size-4" /> : <WifiOff className="size-4" />} {online ? "Ao vivo" : "Reconectando…"}
        </span>
        {/* Um botão só: liga/desliga a preferência. Bloqueado, o toque nele libera o som (não desliga). */}
        <button type="button" aria-pressed={somLigado}
          title={!somLigado ? "Ligar o som dos pedidos" : desbloqueado ? "Desligar o som dos pedidos" : "Toque para liberar o som"}
          onPointerDown={() => { bloqueadoNoToque.current = precisaDesbloquear; }}
          onKeyDown={() => { bloqueadoNoToque.current = precisaDesbloquear; }}
          onClick={() => {
            if (bloqueadoNoToque.current) bloqueadoNoToque.current = false;
            else setSomLigado(!somLigado);
          }}
          className={`flex h-10 items-center gap-2 rounded-lg px-3 text-sm font-semibold ${!somLigado
            ? "border border-neutral-300 text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
            : desbloqueado ? "bg-emerald-100 text-emerald-800 hover:bg-emerald-200 dark:bg-emerald-950 dark:text-emerald-300"
            : "animate-pulse bg-amber-400 text-amber-950"}`}>
          {somLigado ? <Volume2 className="size-4" /> : <VolumeX className="size-4" />}
          {!somLigado ? "Som desligado" : desbloqueado ? `Som ligado${haPendente ? " · tocando" : ""}` : "Som bloqueado"}
        </button>
        <label className="flex cursor-pointer items-center gap-2 rounded-full border border-neutral-300 px-3 py-1 text-sm font-medium dark:border-neutral-700">
          <Printer className="size-4" /> Impressão automática
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} className="size-4 accent-rose-600" />
        </label>
        <label className="relative w-full sm:w-56">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-neutral-400" />
          <input type="search" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar nº ou cliente"
            aria-label="Buscar pedido"
            className="h-10 w-full rounded-lg border border-neutral-300 bg-transparent pr-3 pl-9 text-sm dark:border-neutral-700" />
        </label>
        <button onClick={() => setNovo(true)}
          className="flex h-10 items-center gap-2 rounded-lg bg-rose-600 px-4 font-semibold text-white hover:bg-rose-700">
          <Plus className="size-5" /> Novo pedido
        </button>
        {haPendente && !somLigado && (
          <span role="alert" className="flex w-full items-center gap-1.5 rounded-lg bg-amber-100 px-3 py-1.5 text-sm font-semibold text-amber-950">
            <VolumeX className="size-4" />
            Há {pendentes.length} pedido(s) aguardando confirmação. O som está desligado: ligue para ouvir o alerta em loop.
          </span>
        )}
      </header>

      <div className="space-y-3 px-4 pt-4 lg:px-6">
        <div className="flex gap-1 rounded-xl bg-neutral-200/70 p-1 dark:bg-neutral-800" role="tablist">
          {ABAS.map(([a, rotulo]) => (
            <button key={a} role="tab" aria-selected={a === aba} onClick={() => setAba(a)}
              className={`flex h-10 flex-1 items-center justify-center gap-2 rounded-lg text-sm font-semibold ${
                a === aba ? "bg-white shadow-sm dark:bg-neutral-950" : "text-neutral-600 dark:text-neutral-400"}`}>
              {rotulo}
              <span className={`rounded-full px-2 text-xs ${ativosPor(a) ? "bg-rose-600 text-white" : "bg-neutral-300 dark:bg-neutral-700"}`}>{ativosPor(a)}</span>
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          {([[false, "Tudo"], [true, "Em aberto"]] as const).map(([v, rotulo]) => (
            <button key={rotulo} onClick={() => setSoAbertos(v)} aria-pressed={v === soAbertos}
              className={`h-9 shrink-0 rounded-full px-4 text-sm font-medium ${
                v === soAbertos ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-900" : "border border-neutral-300 dark:border-neutral-700"}`}>
              {rotulo}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 space-y-4 p-4 lg:px-6">
        {aba === "mesa" && <Comandas empresaId={equipe.empresa_id} empresaNome={equipe.nome} versao={versaoMesas} formas={equipe.formas} config={equipe.config} />}

        {haPendente && (
          <section className="rounded-2xl border-2 border-amber-400 bg-amber-50 p-4 shadow-md dark:bg-amber-950/30"
            aria-labelledby="pedidos-pendentes-titulo">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 id="pedidos-pendentes-titulo" className="text-lg font-bold text-amber-950 dark:text-amber-100">
                Aguardando aceite ({pendentes.length})
              </h2>
              <span className="text-sm font-medium text-amber-900 dark:text-amber-200">Aceite automático após 5 minutos</span>
            </div>
            <ul className="space-y-3">
              {pendentes.map((p) => {
                const ocupado = aceitandoId === p.id || recusandoId === p.id;
                return (
                  <li key={p.id} className="rounded-xl border border-amber-300 bg-white p-4 dark:border-amber-800 dark:bg-neutral-900">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="text-xl font-black">Pedido #{p.numero} · {p.tipo === "entrega" ? "Delivery" : "Retirada"}</p>
                        <p className="text-sm text-neutral-600 dark:text-neutral-300">
                          {p.cliente_nome ?? "Cliente"}{p.cliente_telefone ? ` · ${p.cliente_telefone}` : ""}
                          {" · "}<Decorrido desde={p.created_at} agora={agora} />
                        </p>
                      </div>
                      <span className="rounded-full bg-amber-400 px-3 py-1 text-sm font-bold text-amber-950">
                        Confirme ou recuse
                      </span>
                    </div>
                    {p.tipo === "entrega" && (
                      <p className="mt-2 text-sm">
                        <b>Endereço:</b> {p.endereco || "—"}{p.bairro_nome ? ` · ${p.bairro_nome}` : ""}
                      </p>
                    )}
                    <ul className="mt-3 space-y-1 border-t border-neutral-200 pt-3 text-sm dark:border-neutral-700">
                      {p.pedido_itens.map((item, n) => (
                        <li key={`${item.nome}-${n}`}>
                          {item.quantidade}x {item.nome}
                          {item.ponto_carne ? ` · Ponto: ${item.ponto_carne}` : ""}
                          {item.adicionais?.length ? ` · + ${item.adicionais.map((a) => `${a.nome} (${brl(a.preco)})`).join(", ")}` : ""}
                          {item.observacao ? ` · ${item.observacao}` : ""}
                        </li>
                      ))}
                    </ul>
                    {p.observacao && <p className="mt-2 text-sm"><b>Observação:</b> {p.observacao}</p>}
                    <p className="mt-3 text-sm">
                      Subtotal {brl(p.subtotal)}
                      {p.tipo === "entrega" ? ` · Entrega ${brl(p.taxa_entrega)}` : ""}
                      {p.desconto > 0 ? ` · ${rotuloDesconto(p.cupons?.codigo, p.pontos_usados)} −${brl(p.desconto)}` : ""}
                      {` · Total ${brl(p.total)}`}
                      {p.forma_pagamento ? ` · ${FORMAS[p.forma_pagamento]}` : ""}
                    </p>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <button type="button" disabled={ocupado} onClick={() => aceitar(p)}
                        className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-emerald-600 px-5 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
                        <Check className="size-5" /> {aceitandoId === p.id ? "Aceitando…" : "Aceitar"}
                      </button>
                      <button type="button" disabled={ocupado} onClick={() => { setRecusando(p); setMotivoRecusa(""); }}
                        className="inline-flex h-11 items-center justify-center gap-2 rounded-lg border border-red-300 px-5 font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-800 dark:text-red-300 dark:hover:bg-red-950">
                        <Ban className="size-5" /> Recusar
                      </button>
                      <button type="button" onClick={() => setDetalhe(p)} className={`${acao} h-11`}>
                        <Eye className="size-4" /> Detalhes
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {!carregado ? (
          <div className="space-y-2">{[0, 1, 2].map((n) => <div key={n} className="h-24 animate-pulse rounded-xl bg-neutral-200 dark:bg-neutral-800" />)}</div>
        ) : lista.length === 0 ? (
          <p className="rounded-xl border border-dashed border-neutral-300 p-8 text-center text-neutral-500 dark:border-neutral-700">
            {termo ? "Nenhum pedido encontrado." : "Nenhum pedido aqui por enquanto."}
          </p>
        ) : (
          <ul className="space-y-2">
            {lista.map((p) => (
              <LinhaPedido key={p.id} p={p} agora={agora} mudarStatus={mudarStatus} cancelar={cancelar}
                detalhes={() => setDetalhe(p)} pagar={() => setPagando({ p, finalizar: false })}
                reimprimir={() => { cuponsPedido(equipe.nome, p, equipe.config).forEach((html) => imprimir(html)); toast.ok(`Imprimindo #${p.numero}`); }} />
            ))}
          </ul>
        )}
      </div>

      {prontos.length > 0 && (
        <footer className="sticky bottom-0 border-t border-neutral-200 bg-white/95 px-4 py-3 backdrop-blur lg:px-6 dark:border-neutral-800 dark:bg-neutral-900/95">
          <button onClick={() => finalizarProntos(prontos)}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 font-semibold text-white hover:bg-emerald-700 sm:w-auto sm:px-5">
            <CheckCheck className="size-5" /> Finalizar todos os prontos ({prontos.length})
          </button>
        </footer>
      )}

      {novo && <NovoPedido empresaId={equipe.empresa_id} formas={equipe.formas} fechar={() => setNovo(false)} />}
      {detalhe && <DetalhesModal p={pedidos.find((x) => x.id === detalhe.id) ?? detalhe} fechar={() => setDetalhe(null)} />}
      {recusando && (
        <Modal titulo={`Recusar pedido #${recusando.numero}`} fechar={() => setRecusando(null)}
          rodape={
            <div className="flex gap-2">
              <button type="button" disabled={recusandoId === recusando.id} onClick={() => setRecusando(null)}
                className="h-11 flex-1 rounded-lg border border-neutral-300 font-semibold dark:border-neutral-700">
                Voltar
              </button>
              <button type="button" disabled={recusandoId === recusando.id} onClick={confirmarRecusa}
                className="h-11 flex-1 rounded-lg bg-red-600 font-semibold text-white disabled:opacity-50">
                {recusandoId === recusando.id ? "Recusando…" : "Confirmar recusa"}
              </button>
            </div>
          }>
          <div className="space-y-3 p-5">
            <p className="text-sm text-neutral-600 dark:text-neutral-300">
              O cliente será avisado. O uso do cupom será devolvido. O motivo é opcional.
            </p>
            <label className="block">
              <span className="mb-1 block text-sm font-medium">Motivo (opcional)</span>
              <textarea value={motivoRecusa} onChange={(e) => setMotivoRecusa(e.target.value)} maxLength={300} rows={3}
                placeholder="Ex.: não atendemos esse endereço hoje"
                className="w-full rounded-lg border border-neutral-300 bg-transparent p-3 dark:border-neutral-700" />
            </label>
          </div>
        </Modal>
      )}
      {pagando && (
        <PagarModal p={pagando.p} finalizar={pagando.finalizar} formas={equipe.formas} empresaId={equipe.empresa_id}
          fechar={() => setPagando(null)} salvo={(campos) => { guardar({ ...pagando.p, ...campos }); setPagando(null); }} />
      )}
    </section>
    </>
  );
}

function Decorrido({ desde, agora }: { desde: string; agora: number }) {
  const min = Math.max(0, Math.floor((agora - Date.parse(desde)) / 60_000));
  const cls = min > 30 ? "bg-red-600 text-white" : min > 15 ? "bg-orange-500 text-black" : "bg-neutral-200 dark:bg-neutral-700";
  const texto = min < 60 ? `${min} min` : `${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}`;
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-sm font-bold tabular-nums ${cls}`}>
      <Clock className="size-3.5" /> {texto}
    </span>
  );
}

const acao = "inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-neutral-300 px-3 text-sm font-medium hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800";

function LinhaPedido({ p, agora, mudarStatus, cancelar, detalhes, pagar, reimprimir }: {
  p: PedidoBalcao; agora: number; mudarStatus: (p: PedidoBalcao, s: StatusPedido) => void;
  cancelar: (p: PedidoBalcao) => void; detalhes: () => void; pagar: () => void; reimprimir: () => void;
}) {
  const tipo = p.tipo === "mesa" ? `Mesa ${p.comandas?.mesas?.numero ?? "?"}` : p.tipo === "entrega" ? "Delivery" : "Balcão";
  const wa = linkWhatsApp(p.cliente_telefone);
  const ativo = ATIVOS.includes(p.status);
  const qtdItens = p.pedido_itens.reduce((s, i) => s + i.quantidade, 0);
  return (
    <li className={`grid grid-cols-2 items-center gap-x-3 gap-y-3 rounded-xl border bg-white p-3 shadow-sm lg:grid-cols-[6.5rem_8.5rem_8rem_10.5rem_minmax(0,1fr)_auto] lg:gap-y-0 dark:bg-neutral-900 ${
      p.status === "novo" ? "border-rose-300 dark:border-rose-900" : "border-neutral-200 dark:border-neutral-800"}`}>
      <div>
        <p className="text-2xl leading-none font-black tabular-nums">#{p.numero}</p>
        <p className="mt-1 text-sm font-medium text-neutral-600 dark:text-neutral-400">{tipo}</p>
      </div>
      <div className="justify-self-end lg:justify-self-start">
        {ativo ? <Decorrido desde={p.created_at} agora={agora} /> : <span className="text-sm text-neutral-500">Finalizado</span>}
        <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
          {new Date(p.created_at).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
        </p>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <span className={`rounded-md px-2 py-0.5 text-xs font-bold ${COR_STATUS[p.status]}`}>{ROTULO_STATUS[p.status]}</span>
        <span className={`rounded-md border px-1.5 py-0.5 text-[11px] font-bold ${COR_ORIGEM[p.origem]}`}>{ORIGEM[p.origem]}</span>
      </div>
      <div className="justify-self-end text-right lg:justify-self-start lg:text-left">
        <p className="text-lg font-bold tabular-nums">{brl(p.total)}</p>
        {p.desconto > 0 && <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
          {rotuloDesconto(p.cupons?.codigo, p.pontos_usados)} · −{brl(p.desconto)}
        </p>}
        <p className="flex flex-wrap items-center justify-end gap-1 text-xs lg:justify-start">
          <span className={`rounded px-1.5 py-0.5 font-bold ${p.pago ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
            : p.fiado ? "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" : "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300"}`}>
            {p.pago ? "Pago" : p.fiado ? "Fiado" : "Não pago"}
          </span>
          {p.forma_pagamento && <span className="text-neutral-600 dark:text-neutral-400">{FORMAS[p.forma_pagamento]}</span>}
        </p>
        {p.troco_para != null && <p className="text-xs font-medium text-amber-700 dark:text-amber-400">Troco para {brl(p.troco_para)}</p>}
      </div>
      <div className="col-span-2 flex min-w-0 items-center gap-2 lg:col-span-1">
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{p.cliente_nome ?? p.membros?.nome ?? "—"}</p>
          <p className="truncate text-xs text-neutral-500 dark:text-neutral-400">
            {qtdItens} {qtdItens === 1 ? "item" : "itens"}{p.bairro_nome ? ` · ${p.bairro_nome}` : ""}
          </p>
        </div>
        {wa && (
          <a href={wa} target="_blank" rel="noopener noreferrer" aria-label={`WhatsApp de ${p.cliente_nome ?? "cliente"}`}
            className="flex size-9 shrink-0 items-center justify-center rounded-lg text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950">
            <MessageCircle className="size-5" />
          </a>
        )}
        <button onClick={detalhes} aria-label={`Detalhes do pedido ${p.numero}`}
          className="flex size-9 shrink-0 items-center justify-center rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800">
          <Eye className="size-5" />
        </button>
      </div>
      <div className="col-span-2 flex flex-wrap items-center gap-1.5 lg:col-span-1 lg:justify-end">
        <button onClick={reimprimir} aria-label={`Imprimir pedido ${p.numero}`} className={acao}><Printer className="size-4" /></button>
        <select value={p.status} onChange={(e) => mudarStatus(p, e.target.value as StatusPedido)} aria-label="Status"
          className="h-9 rounded-lg border border-neutral-300 bg-transparent px-2 text-sm font-medium dark:border-neutral-700 dark:bg-neutral-900">
          {(p.tipo === "entrega" ? ["novo", "preparo", "pronto", "saiu", "entregue"] as const : ["novo", "preparo", "pronto", "entregue"] as const).map((s) => <option key={s} value={s}>{ROTULO_STATUS[s]}</option>)}
        </select>
        {!p.pago && p.tipo !== "mesa" && (
          <button onClick={pagar} className={acao}><Wallet className="size-4" /> Pagar</button>
        )}
        {ativo && (
          <button onClick={() => mudarStatus(p, "entregue")}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-neutral-900 px-3 text-sm font-semibold text-white dark:bg-white dark:text-neutral-900">
            Finalizar
          </button>
        )}
        <details className="relative">
          <summary aria-label="Mais ações" className={`${acao} list-none px-2 [&::-webkit-details-marker]:hidden`}>
            <MoreVertical className="size-4" />
          </summary>
          <div className="absolute right-0 z-20 mt-1 w-44 rounded-lg border border-neutral-200 bg-white p-1 shadow-lg dark:border-neutral-700 dark:bg-neutral-900">
            {p.pago && p.tipo !== "mesa" && (
              <button onClick={(e) => { e.currentTarget.closest("details")!.open = false; pagar(); }}
                className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800">
                <Wallet className="size-4" /> Pagamento
              </button>
            )}
            <button onClick={(e) => { e.currentTarget.closest("details")!.open = false; cancelar(p); }}
              className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-red-600 hover:bg-red-50 dark:hover:bg-red-950">
              <Ban className="size-4" /> Cancelar pedido
            </button>
          </div>
        </details>
      </div>
    </li>
  );
}

function DetalhesModal({ p, fechar }: { p: PedidoBalcao; fechar: () => void }) {
  return <Modal titulo={`Pedido #${p.numero}`} fechar={fechar}><DetalhePedido p={p} /></Modal>;
}

function PagarModal({ p, finalizar, formas, empresaId, fechar, salvo }: {
  p: PedidoBalcao; finalizar: boolean; formas: FormaPagamento[]; empresaId: string;
  fechar: () => void; salvo: (campos: Partial<PedidoBalcao>) => void;
}) {
  const [caixa, recarregarCaixa] = useCaixaAberto(empresaId);
  const [forma, setForma] = useState<FormaPagamento | null>(p.forma_pagamento && formas.includes(p.forma_pagamento) ? p.forma_pagamento : null);
  const [recebido, setRecebido] = useState("");
  const [salvando, setSalvando] = useState(false);
  const valorRecebido = Number(recebido.replace(",", ".")) || 0;

  // pago_em e caixa_id são preenchidos pelo banco (trigger pedidos_caixa).
  async function salvar(campos: Partial<PedidoBalcao>, mensagem: string) {
    setSalvando(true);
    const { error } = await supabase.from("pedidos").update(campos).eq("id", p.id);
    setSalvando(false);
    if (error) return toast.erro(error.message);
    toast.ok(mensagem);
    salvo(campos);
  }

  const receber = { pago: true, forma_pagamento: forma, ...(finalizar ? { status: "entregue" as const } : {}) };
  const semCaixa = caixa === null && !p.pago;

  return (
    <Modal titulo={`${finalizar ? "Finalizar" : "Pagamento"} · #${p.numero}`} fechar={fechar}
      rodape={p.pago ? (
        <button disabled={salvando} onClick={() => salvar({ pago: false }, "Pagamento desfeito")}
          className="h-12 w-full rounded-lg border border-red-300 font-semibold text-red-600 disabled:opacity-50">
          Desfazer pagamento
        </button>
      ) : (
        <div className="space-y-2">
          <button disabled={!forma || !caixa || salvando}
            onClick={() => salvar(receber, finalizar ? `Pedido #${p.numero} recebido e finalizado` : `Pedido #${p.numero} pago`)}
            className="h-12 w-full rounded-lg bg-emerald-600 font-semibold text-white disabled:opacity-50">
            {finalizar ? `Receber ${brl(p.total)} e finalizar` : `Confirmar pagamento de ${brl(p.total)}`}
          </button>
          {p.fiado ? (
            <button disabled={salvando} onClick={() => salvar({ fiado: false }, `Pedido #${p.numero} saiu do fiado`)}
              className="h-11 w-full rounded-lg border border-neutral-300 font-semibold dark:border-neutral-700">
              Tirar do fiado
            </button>
          ) : p.cliente_telefone ? (
            <button disabled={salvando}
              onClick={() => salvar({ fiado: true, ...(finalizar ? { status: "entregue" as const } : {}) }, `Pedido #${p.numero} na conta de ${p.cliente_nome ?? "cliente"}`)}
              className="h-11 w-full rounded-lg border border-amber-400 font-semibold text-amber-800 dark:text-amber-300">
              Pôr no fiado (pagar depois)
            </button>
          ) : (
            <p className="text-center text-xs text-neutral-500">Para pôr no fiado, o pedido precisa do telefone do cliente.</p>
          )}
          {finalizar && (
            <button disabled={salvando} onClick={() => salvar({ status: "entregue" }, `Pedido #${p.numero} finalizado sem receber`)}
              className="h-11 w-full rounded-lg border border-neutral-300 font-semibold dark:border-neutral-700">
              Finalizar sem receber
            </button>
          )}
        </div>
      )}>
      <div className="space-y-4 p-5">
        <p className="text-center text-3xl font-bold tabular-nums">{brl(p.total)}</p>
        {p.pago ? (
          <p className="text-center text-neutral-600 dark:text-neutral-300">
            Pago {p.forma_pagamento && `em ${FORMAS[p.forma_pagamento]}`}
            {p.pago_em && ` às ${new Date(p.pago_em).toLocaleTimeString("pt-BR", { timeStyle: "short" })}`}.
          </p>
        ) : (
          <>
            {semCaixa && <AbrirCaixa empresaId={empresaId} aberto={recarregarCaixa} compacto />}
            <EscolhaPagamento formas={formas} valor={forma} mudar={setForma} />
            {forma === "dinheiro" && (
              <label className="block">
                <span className="mb-1 block text-sm font-medium">Valor recebido (para calcular o troco)</span>
                <input value={recebido} onChange={(e) => setRecebido(e.target.value.replace(/[^\d,.]/g, ""))} inputMode="decimal"
                  placeholder={p.troco_para != null ? String(p.troco_para).replace(".", ",") : "0,00"}
                  className="h-12 w-full rounded-lg border border-neutral-300 bg-transparent px-3 text-base dark:border-neutral-700" />
                {valorRecebido >= p.total && (
                  <span className="mt-2 block text-lg font-bold text-emerald-700 dark:text-emerald-400">Troco: {brl(valorRecebido - p.total)}</span>
                )}
              </label>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
