"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Bike, ChevronLeft, Store } from "lucide-react";
import { LinhaEditor } from "@/components/linha";
import { AceiteLegal } from "@/components/links-legais";
import { CampoTroco, ChavePix, EscolhaPagamento, trocoInvalido, trocoNumero } from "@/components/pagamento";
import { gravar } from "@/lib/armazenado";
import { mascaraTelefone } from "@/lib/telefone";
import { type LinhaCarrinho, paraRpc } from "@/lib/linhas";
import { lerStatusLoja, type StatusLoja } from "@/lib/status-loja";
import { createPublicoClient as createClient } from "@/lib/supabase/publico";
import { type AdicionalPublico, type BairroPublico, brl, type EmpresaPublica, type FormaPagamento, type ItemPublico } from "@/lib/tipos";
import type { UltimoPedido } from "./cardapio";

const input =
  "h-14 w-full rounded-xl border border-neutral-300 bg-white px-4 text-base outline-none focus:border-(--cor) focus:ring-2 focus:ring-(--cor)/30";
const ETAPAS = ["Sacola", "Entrega", "Revisar"] as const;

type Props = {
  empresa: EmpresaPublica; statusLoja: StatusLoja; statusErro: string;
  bairros: BairroPublico[]; linhas: LinhaCarrinho[]; porId: Map<string, ItemPublico>;
  adicionalPorId: Map<string, AdicionalPublico>; unitario: (l: LinhaCarrinho) => number;
  subtotal: number; cupomInicial?: string | null; setLinhas: (l: LinhaCarrinho[]) => void; fechar: () => void;
};

export function Checkout({ empresa, statusLoja, statusErro, bairros, linhas, porId, adicionalPorId, unitario, subtotal, cupomInicial, setLinhas, fechar }: Props) {
  const extras = (l: LinhaCarrinho) => (l.adicionais ?? []).map((id) => adicionalPorId.get(id)?.nome).filter(Boolean).join(", ");
  const router = useRouter();
  const [etapa, setEtapa] = useState(0);
  const [tipo, setTipo] = useState<"entrega" | "retirada">(empresa.aceita_entrega ? "entrega" : "retirada");
  const [bairroId, setBairroId] = useState("");
  const [nome, setNome] = useState("");
  const [telefone, setTelefone] = useState("");
  const [endereco, setEndereco] = useState("");
  const [observacao, setObservacao] = useState("");
  const [forma, setForma] = useState<FormaPagamento | null>(null);
  const [troco, setTroco] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState("");
  const [cupom, setCupom] = useState("");
  const [validacaoCupom, setValidacaoCupom] = useState<{ chave: string; ok: boolean; desconto?: number; erro?: string } | null>(null);
  const [fidelidade, setFidelidade] = useState<{ telefone: string; saldo: number; pontos_resgate: number; valor_resgate: number; pontos_por_real: number } | null>(null);
  const [usarPontos, setUsarPontos] = useState(false);
  const autoPreenchimento = useRef<{ telefone: string; nome: string | null; endereco: string | null; bairroId: string | null } | null>(null);
  const telefoneDigitos = telefone.replace(/\D/g, "");

  const bairro = tipo === "entrega" ? bairros.find((b) => b.id === bairroId) : undefined;
  const taxa = bairro?.taxa ?? 0;
  const faltaMinimo = bairro && subtotal < bairro.pedido_minimo ? bairro.pedido_minimo - subtotal : 0;
  const codigoCupom = cupom.trim().toUpperCase();
  const chaveValidacao = `${codigoCupom}|${subtotal}|${tipo}|${bairro?.id ?? ""}|${telefone}`;
  const validacaoAtual = validacaoCupom?.chave === chaveValidacao ? validacaoCupom : null;
  const desconto = validacaoAtual?.ok ? Math.min(Number(validacaoAtual.desconto ?? 0), subtotal) : 0;
  // Mesma conta do banco (_resgatar_pontos): blocos inteiros que cabem no saldo e no subtotal com cupom.
  const fid = fidelidade?.telefone === telefoneDigitos ? fidelidade : null;
  const blocos = fid ? Math.min(Math.floor(fid.saldo / fid.pontos_resgate), Math.floor((subtotal - desconto) / fid.valor_resgate)) : 0;
  const descontoPontos = usarPontos && blocos > 0 ? blocos * fid!.valor_resgate : 0;
  const total = subtotal + taxa - desconto - descontoPontos;
  const pontosGanhar = fid ? Math.floor((total - taxa) * fid.pontos_por_real) : 0;
  const pagamentoPendente = etapa === 2 && (!forma || (forma === "dinheiro" && trocoInvalido(troco, total)));

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const codigo = params.get("cupom") ?? cupomInicial;
    if (!codigo) return;
    const timer = window.setTimeout(() => setCupom(codigo.toUpperCase()), 0);
    return () => window.clearTimeout(timer);
  }, [cupomInicial]);

  useEffect(() => {
    if (telefoneDigitos.length < 10) return;
    let ativo = true;
    const timer = setTimeout(() => {
      createClient().rpc("fidelidade_cliente", { p_empresa_id: empresa.id, p_telefone: telefoneDigitos })
        .then(({ data }) => {
          if (!ativo || !data) return;
          const f = data as { saldo: number; pontos_resgate: number; valor_resgate: number; pontos_por_real: number };
          setFidelidade({ telefone: telefoneDigitos, saldo: Number(f.saldo), pontos_resgate: Number(f.pontos_resgate),
            valor_resgate: Number(f.valor_resgate), pontos_por_real: Number(f.pontos_por_real) });
        });
      createClient().rpc("cliente_por_telefone", { p_empresa_id: empresa.id, p_telefone: telefoneDigitos })
        .then(({ data, error: erroRpc }) => {
          if (!ativo) return;
          if (erroRpc) return setErro(erroRpc.message);
          const salvo = data as { nome?: string | null; endereco?: string | null; bairro_id?: string | null } | null;
          if (!salvo) return;
          setNome((atual) => atual || salvo.nome || "");
          setEndereco((atual) => atual || salvo.endereco || "");
          setBairroId((atual) => atual || salvo.bairro_id || "");
          autoPreenchimento.current = {
            telefone: telefoneDigitos, nome: salvo.nome ?? null,
            endereco: salvo.endereco ?? null, bairroId: salvo.bairro_id ?? null,
          };
        });
    }, 350);
    return () => { ativo = false; clearTimeout(timer); };
  }, [empresa.id, telefoneDigitos]);

  useEffect(() => {
    const codigo = codigoCupom;
    if (!codigo) return;
    let ativo = true;
    const timer = setTimeout(() => {
      createClient().rpc("validar_cupom", {
        p_empresa_id: empresa.id,
        p_codigo: codigo,
        p_subtotal: subtotal,
        p_tipo: tipo,
        p_bairro_id: bairro?.id ?? null,
        p_telefone: telefone || null,
      }).then(({ data, error: erroRpc }) => {
        if (!ativo) return;
        if (erroRpc) return setValidacaoCupom({ chave: chaveValidacao, ok: false, erro: erroRpc.message });
        setValidacaoCupom({ chave: chaveValidacao, ...(data as { ok: boolean; desconto?: number; erro?: string }) });
      });
    }, 300);
    return () => { ativo = false; clearTimeout(timer); };
  }, [bairro?.id, chaveValidacao, codigoCupom, empresa.id, subtotal, telefone, tipo]);

  function mudarTelefone(valor: string) {
    const formatado = mascaraTelefone(valor);
    const digitos = formatado.replace(/\D/g, "");
    const anterior = autoPreenchimento.current;
    if (anterior && anterior.telefone !== digitos) {
      if (nome === anterior.nome) setNome("");
      if (endereco === anterior.endereco) setEndereco("");
      if (bairroId === anterior.bairroId) setBairroId("");
      autoPreenchimento.current = null;
    }
    setTelefone(formatado);
  }

  function voltar() {
    setErro("");
    if (etapa === 0) fechar();
    else setEtapa(etapa - 1);
  }

  async function enviar() {
    setErro("");
    setEnviando(true);
    const supabase = createClient();
    const statusResposta = await supabase.rpc("status_loja", { p_empresa_id: empresa.id });
    if (statusResposta.error) {
      setEnviando(false);
      return setErro("Não foi possível confirmar o horário da loja. Tente novamente.");
    }
    let atual: StatusLoja;
    try {
      atual = lerStatusLoja(statusResposta.data);
    } catch {
      setEnviando(false);
      return setErro("Não foi possível confirmar o horário da loja. Tente novamente.");
    }
    if (!atual.aberto) {
      setEnviando(false);
      return setErro("A loja está fechada no momento. Confira os horários de funcionamento e tente novamente.");
    }
    const { data, error } = await supabase.rpc("criar_pedido_publico", {
      p_slug: empresa.slug,
      p_tipo: tipo,
      p_itens: paraRpc(linhas),
      p_cliente_nome: nome.trim(),
      p_cliente_telefone: telefone.trim(),
      p_endereco: tipo === "entrega" ? endereco.trim() : null,
      p_bairro_id: bairro?.id ?? null,
      p_observacao: observacao.trim() || null,
      p_forma_pagamento: forma,
      p_troco_para: forma === "dinheiro" ? trocoNumero(troco) : null,
      p_cupom: cupom.trim() || null,
      p_usar_pontos: descontoPontos > 0,
    });
    if (error) {
      setEnviando(false);
      return setErro(error.message);
    }
    // Só para a mensagem de WhatsApp da página do pedido (o banco não devolve dados pessoais pelo link).
    try { sessionStorage.setItem(`pedido:${data.id}`, JSON.stringify({ nome: nome.trim(), telefone: telefone.trim(), endereco: tipo === "entrega" ? endereco.trim() : "" })); } catch {}
    gravar(`telefone:${empresa.slug}`, telefoneDigitos);
    gravar(`ultimo:${empresa.slug}`, { em: new Date().toISOString(), linhas } satisfies UltimoPedido);
    setLinhas([]);
    router.push(`/${empresa.slug}/pedido/${data.id}`);
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-2xl flex-col bg-white">
      <header className="sticky top-0 z-10 border-b border-neutral-200 bg-white px-2 py-2">
        <div className="flex items-center gap-1">
          <button onClick={voltar} aria-label={etapa === 0 ? "Voltar ao cardápio" : "Etapa anterior"}
            className="flex size-12 items-center justify-center rounded-full">
            <ChevronLeft className="size-6" />
          </button>
          <h1 className="text-lg font-bold">{ETAPAS[etapa]}</h1>
          <span className="ml-auto pr-3 text-sm text-neutral-500">Etapa {etapa + 1} de 3</span>
        </div>
        <ol className="flex gap-2 px-3 pb-1" aria-hidden>
          {ETAPAS.map((e, n) => (
            <li key={e} className={`h-1.5 flex-1 rounded-full ${n <= etapa ? "bg-(--cor)" : "bg-neutral-200"}`} />
          ))}
        </ol>
      </header>

      <form className="flex flex-1 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          if (etapa < 2) return setEtapa(etapa + 1);
          enviar();
        }}>
        <div className="flex-1 space-y-4 p-4">
          {etapa === 0 && (
            <ul className="divide-y divide-neutral-200">
              {linhas.map((l) => (
                <li key={l.id}>
                  <LinhaEditor linha={l} linhas={linhas} setLinhas={setLinhas}
                    nome={porId.get(l.item_id)!.nome} preco={unitario(l)} extras={extras(l)} />
                </li>
              ))}
            </ul>
          )}

          {etapa === 1 && (
            <>
              {empresa.aceita_entrega && empresa.aceita_retirada && (
                <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Como quer receber">
                  {([["entrega", "Entrega", Bike], ["retirada", "Retirada", Store]] as const).map(([v, rotulo, Icone]) => (
                    <button key={v} type="button" role="radio" aria-checked={tipo === v} onClick={() => setTipo(v)}
                      className={`flex h-16 items-center justify-center gap-2 rounded-xl border-2 font-semibold ${
                        tipo === v ? "border-(--cor) bg-(--cor)/10" : "border-neutral-200"}`}>
                      <Icone className="size-5" /> {rotulo}
                    </button>
                  ))}
                </div>
              )}
              {/* Telefone primeiro: cliente que já pediu tem nome, bairro e endereço preenchidos sozinhos. */}
              <label className="block">
                <span className="mb-1 block text-sm font-medium">Telefone / WhatsApp</span>
                <input required type="tel" inputMode="tel" autoComplete="tel" placeholder="(00) 00000-0000"
                  value={telefone} onChange={(e) => mudarTelefone(e.target.value)}
                  pattern=".{14,}" title="Informe o telefone com DDD" className={input} />
              </label>
              <label className="block">
                <span className="mb-1 block text-sm font-medium">Seu nome</span>
                <input required value={nome} onChange={(e) => setNome(e.target.value)} autoComplete="name" className={input} />
              </label>
              {tipo === "entrega" ? (
                <>
                  <label className="block">
                    <span className="mb-1 block text-sm font-medium">Bairro</span>
                    <select required value={bairroId} onChange={(e) => setBairroId(e.target.value)} className={input}>
                      <option value="">Selecione o bairro</option>
                      {bairros.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.nome} — {b.taxa === 0 ? "grátis" : brl(b.taxa)}{b.pedido_minimo > 0 ? ` (mín. ${brl(b.pedido_minimo)})` : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-sm font-medium">Endereço</span>
                    <input required value={endereco} onChange={(e) => setEndereco(e.target.value)}
                      placeholder="Rua, número, complemento" autoComplete="street-address" className={input} />
                  </label>
                </>
              ) : (
                empresa.endereco && (
                  <p className="rounded-xl bg-neutral-100 p-4 text-sm"><b>Retirar em:</b> {empresa.endereco}</p>
                )
              )}
            </>
          )}

          {etapa === 2 && (
            <>
              <section className="rounded-2xl border border-neutral-200 p-4">
                <h2 className="mb-2 font-semibold">Itens</h2>
                <ul className="space-y-1.5 text-sm">
                  {linhas.map((l) => {
                    const i = porId.get(l.item_id)!;
                    return (
                      <li key={l.id}>
                        <div className="flex justify-between gap-2"><span>{l.quantidade}x {i.nome}</span><span>{brl(unitario(l) * l.quantidade)}</span></div>
                        {l.ponto_carne && <p className="font-medium text-rose-700">Ponto: {l.ponto_carne}</p>}
                        {extras(l) && <p className="font-medium text-emerald-700">+ {extras(l)}</p>}
                        {l.observacao.trim() && <p className="text-neutral-500">» {l.observacao}</p>}
                      </li>
                    );
                  })}
                </ul>
              </section>
              <section className="rounded-2xl border border-neutral-200 p-4 text-sm">
                <h2 className="mb-1 font-semibold">{tipo === "entrega" ? "Entrega" : "Retirada"}</h2>
                <p>{nome} · {telefone}</p>
                {tipo === "entrega" && <p className="text-neutral-600">{endereco} — {bairro?.nome}</p>}
              </section>
              <section className="space-y-3">
                <h2 className="font-semibold">Como vai pagar?</h2>
                <EscolhaPagamento formas={empresa.formas_pagamento} valor={forma} mudar={(f) => { setForma(f); if (f !== "dinheiro") setTroco(null); }} />
                {forma === "dinheiro" && <CampoTroco total={total} valor={troco} mudar={setTroco} />}
                {forma === "pix" && empresa.pix_chave
                  ? <ChavePix chave={empresa.pix_chave} />
                  : <p className="text-xs text-neutral-500">O pagamento é feito na entrega ou na retirada.</p>}
              </section>
              <label className="block">
                <span className="mb-1 block text-sm font-medium">Observação do pedido (opcional)</span>
                <textarea value={observacao} onChange={(e) => setObservacao(e.target.value)} rows={2} maxLength={300}
                  placeholder="Ex.: troco para R$ 50, interfone 12…"
                  className="w-full rounded-xl border border-neutral-300 p-4 text-base outline-none focus:border-(--cor) focus:ring-2 focus:ring-(--cor)/30" />
              </label>
              <label className="block">
                <span className="mb-1 block text-sm font-medium">Cupom</span>
                <input value={cupom} onChange={(e) => setCupom(e.target.value.toUpperCase())} maxLength={30}
                  placeholder="Digite seu cupom" className={input} autoCapitalize="characters" />
                {validacaoAtual && <p role={validacaoAtual.ok ? "status" : "alert"}
                  className={`mt-1 text-sm ${validacaoAtual.ok ? "text-emerald-700" : "text-red-700"}`}>
                  {validacaoAtual.ok ? `Cupom aplicado: −${brl(Number(validacaoAtual.desconto ?? 0))}` : validacaoAtual.erro}
                </p>}
              </label>
              {fid && (
                <section className="rounded-2xl border border-neutral-200 p-4 text-sm">
                  <h2 className="font-semibold">Seus pontos: {fid.saldo}</h2>
                  {blocos > 0 ? (
                    <label className="mt-2 flex items-center gap-3">
                      <input type="checkbox" checked={usarPontos} onChange={(e) => setUsarPontos(e.target.checked)} className="size-5 accent-(--cor)" />
                      Usar {blocos * fid.pontos_resgate} pontos: −{brl(blocos * fid.valor_resgate)}
                    </label>
                  ) : (
                    <p className="mt-1 text-neutral-600">A cada {fid.pontos_resgate} pontos você ganha {brl(fid.valor_resgate)} de desconto.</p>
                  )}
                  {pontosGanhar > 0 && <p className="mt-1 text-emerald-700">Este pedido vale {pontosGanhar} pontos.</p>}
                </section>
              )}
            </>
          )}
        </div>

        <footer className="sticky bottom-0 space-y-3 border-t border-neutral-200 bg-white p-4 pb-[max(env(safe-area-inset-bottom),1rem)]">
          {etapa > 0 && (
            <dl className="space-y-1.5 text-neutral-600">
              <div className="flex justify-between"><dt>Subtotal</dt><dd>{brl(subtotal)}</dd></div>
              {tipo === "entrega" && <div className="flex justify-between"><dt>Taxa de entrega</dt><dd>{bairro ? brl(taxa) : "—"}</dd></div>}
              {desconto > 0 && <div className="flex justify-between text-emerald-700"><dt>Desconto {validacaoCupom?.ok ? `(${cupom.trim().toUpperCase()})` : ""}</dt><dd>−{brl(desconto)}</dd></div>}
              {descontoPontos > 0 && <div className="flex justify-between text-emerald-700"><dt>Pontos</dt><dd>−{brl(descontoPontos)}</dd></div>}
              <div className="flex justify-between pt-1 text-lg font-bold text-neutral-900"><dt>Total</dt><dd>{brl(total)}</dd></div>
            </dl>
          )}
          {faltaMinimo > 0 && (
            <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
              Pedido mínimo para {bairro!.nome}: {brl(bairro!.pedido_minimo)}. Faltam {brl(faltaMinimo)}.
            </p>
          )}
          {erro && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{erro}</p>}
          {etapa === 2 && statusErro && <p role="alert" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{statusErro}</p>}
          {etapa === 2 && !statusLoja.aberto && (
            <p role="alert" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
              A loja está fechada no momento. Confira os horários de funcionamento e volte durante o atendimento.
            </p>
          )}
          {etapa === 2 && <AceiteLegal />}
          <button disabled={enviando || (etapa > 0 && faltaMinimo > 0) || pagamentoPendente
            || (etapa === 2 && (!statusLoja.aberto || !!statusErro))}
            className="flex h-14 w-full items-center justify-between rounded-2xl bg-(--cor) px-5 text-lg font-semibold text-(--cor-texto) disabled:opacity-50">
            <span>{etapa === 0 ? "Continuar" : etapa === 1 ? "Revisar pedido" : enviando ? "Enviando…" : "Confirmar pedido"}</span>
            <span>{brl(etapa > 0 ? total : subtotal)}</span>
          </button>
        </footer>
      </form>
    </main>
  );
}
