import { after, NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { diaOperacional } from "@/lib/horarios";
import { lerStatusLoja } from "@/lib/status-loja";
import { createAdminClient } from "@/lib/supabase/server";
import { numeroWhats, variantesWhats } from "@/lib/telefone";
import { decidir } from "@/lib/whatsapp/decidir";
import { baixarMidia, numeroConectado } from "@/lib/whatsapp/evolution";
import { preencher, variaveisEmpresa } from "@/lib/whatsapp/mensagens";
import { CAMPOS_EMPRESA, enviar, foiDoBot, iaDisponivel, primeiraVez, responderIA, secretOk, textoAtivo, transcrever } from "@/lib/whatsapp/servidor";
import { SITE_URL } from "@/lib/marca";

type Key = { id: string; remoteJid: string; fromMe: boolean; remoteJidAlt?: string; senderPn?: string };
type Msg = {
  key: Key; pushName?: string; messageTimestamp?: number | string;
  message?: {
    conversation?: string; extendedTextMessage?: { text?: string }; imageMessage?: { caption?: string };
    audioMessage?: { mimetype?: string }; reactionMessage?: object; protocolMessage?: object;
  };
};
type Conexao = { empresa_id: string; instancia: string };

// Evolution API → aqui (configurado na criação da instância). Responde 200 na hora; o trabalho roda no after().
export async function POST(request: Request) {
  if (!secretOk(request)) return NextResponse.json({ erro: "Não autorizado" }, { status: 401 });
  const corpo = await request.json().catch(() => null);
  if (!corpo?.instance) return NextResponse.json({ ok: true });
  const origem = SITE_URL;
  // Roda depois da resposta: erro aqui não chega ao onRequestError, por isso o captureException.
  after(() => processar(corpo, origem).catch((e) => {
    console.error("whatsapp webhook:", e);
    Sentry.captureException(e, { tags: { rota: "whatsapp-webhook" } });
  }));
  return NextResponse.json({ ok: true });
}

async function processar(corpo: { event?: string; instance: string; data?: unknown }, origem: string) {
  const admin = createAdminClient();
  const { data: conexao, error } = await admin.from("whatsapp_conexoes").select("empresa_id, instancia")
    .eq("instancia", corpo.instance).maybeSingle();
  if (error) throw new Error(`Ler conexão do WhatsApp: ${error.message}`);
  if (!conexao) return;
  const evento = String(corpo.event ?? "").toLowerCase().replace(/_/g, ".");

  if (evento === "connection.update") {
    const state = (corpo.data as { state?: string })?.state;
    if (state === "open") {
      await admin.from("whatsapp_conexoes").update({
        status: "conectado", conectado_em: new Date().toISOString(), numero: await numeroConectado(conexao.instancia),
      }).eq("empresa_id", conexao.empresa_id);
    } else if (state === "close") {
      await admin.from("whatsapp_conexoes").update({ status: "desconectado" })
        .eq("empresa_id", conexao.empresa_id).eq("status", "conectado");
    }
    return;
  }
  if (evento !== "messages.upsert") return;
  for (const m of [corpo.data].flat() as Msg[]) {
    if (m?.key?.id) await mensagem(admin, conexao, m, origem);
  }
}

async function mensagem(admin: SupabaseClient, conexao: Conexao, m: Msg, origem: string) {
  const jid = m.key.remoteJid ?? "";
  if (!jid || jid.endsWith("@g.us") || jid.endsWith("@broadcast") || jid.endsWith("@newsletter")) return;
  // Reação (👍), edição e apagar não são conversa: não pausam o bot nem contam como mensagem do cliente.
  if (m.message?.reactionMessage || m.message?.protocolMessage) return;
  // Mensagens antigas (sincronização ao conectar, reentrega atrasada): ignora.
  if (Number(m.messageTimestamp) && Number(m.messageTimestamp) < Date.now() / 1000 - 300) return;
  if (!(await primeiraVez(admin, `msg:${m.key.id}`))) return;

  // Contato com endereçamento @lid: usa o número real quando a Evolution manda; senão responde ao próprio JID.
  // senderPn de mensagem fromMe é o número da própria loja, não do cliente.
  const contato = jid.endsWith("@lid") ? (m.key.remoteJidAlt ?? (m.key.fromMe ? undefined : m.key.senderPn) ?? jid) : jid;
  const telefone = contato.endsWith("@s.whatsapp.net") ? contato.split("@")[0] : contato;
  // A resposta do atendente pode vir só com o @lid: a pausa pode estar gravada em qualquer das duas chaves.
  const chaves = [...new Set([telefone, jid.endsWith("@lid") ? jid : telefone])];
  const empresaId = conexao.empresa_id;
  const agora = new Date();
  const mensagemRecebida = m.message?.conversation ?? m.message?.extendedTextMessage?.text ?? m.message?.imageMessage?.caption ?? "";

  if (!m.key.fromMe && /^(SAIR|PARAR)[.!?]*$/i.test(mensagemRecebida.trim())) {
    const tel = numeroWhats(telefone);
    if (tel) {
      const { error } = await admin.from("clientes").update({ optout_ofertas: true })
        .eq("empresa_id", empresaId).in("telefone", variantesWhats(tel));
      if (error) throw new Error(`Não foi possível registrar o opt-out: ${error.message}`);
    }
    await enviar(admin, conexao.instancia, telefone, "Tudo bem! Você não receberá mais ofertas desta loja.");
    return;
  }

  const [{ data: cfgRow }, { data: conversas }] = await Promise.all([
    admin.from("bot_config").select("*").eq("empresa_id", empresaId).maybeSingle(),
    admin.from("bot_conversas").select("telefone, ultima_saudacao, pausado_ate").eq("empresa_id", empresaId).in("telefone", chaves),
  ]);
  const conversa = conversas?.find((c) => c.telefone === telefone);
  const pausadoAte = Math.max(0, ...(conversas ?? []).map((c) => (c.pausado_ate ? Date.parse(c.pausado_ate) : 0)));
  const cfg = cfgRow ?? { ia_ativa: false, pausa_humano_minutos: 30, intervalo_saudacao_horas: 3 };
  const salvarConversa = (campos: object) =>
    admin.from("bot_conversas").upsert({ empresa_id: empresaId, telefone, ...campos }, { onConflict: "empresa_id,telefone" });

  // Atendente respondeu pelo celular: o bot fica quieto com esse contato por um tempo.
  if (m.key.fromMe) {
    // O eco do que o próprio bot enviou pode chegar antes de o envio gravar o id: espera um pouco e confere.
    await new Promise((r) => setTimeout(r, 3000));
    if (await foiDoBot(admin, m.key.id)) return;
    await salvarConversa({ pausado_ate: new Date(agora.getTime() + Math.max(cfg.pausa_humano_minutos, 10) * 60_000).toISOString() });
    return;
  }

  const [{ data: empresa, error: erroEmpresa }, { data: liberada, error: erroLiberada }] = await Promise.all([
    admin.from("empresas").select(CAMPOS_EMPRESA).eq("id", empresaId).single(),
    admin.rpc("empresa_liberada", { p_empresa: empresaId }),
  ]);
  if (erroEmpresa || erroLiberada) throw new Error(`Ler empresa para o WhatsApp: ${(erroEmpresa ?? erroLiberada)!.message}`);
  // Empresa desativada ou teste vencido: bot fica quieto.
  if (!liberada) return;
  const { data: statusDados, error: erroStatus } = await admin.rpc("status_loja", { p_empresa_id: empresaId });
  if (erroStatus) throw new Error("Não foi possível consultar o horário da loja para o WhatsApp.", { cause: erroStatus });
  const statusLoja = lerStatusLoja(statusDados);

  const iaAtiva = cfg.ia_ativa && iaDisponivel(); // toggle ligado e chave configurada
  const audio = !!m.message?.audioMessage;
  let texto = mensagemRecebida;
  if (!texto && audio && iaAtiva) {
    const midia = await baixarMidia(conexao.instancia, m.key);
    if (midia.base64) texto = await transcrever(midia.base64, midia.mimetype ?? m.message?.audioMessage?.mimetype);
  }

  const saudouEm = conversa?.ultima_saudacao ? Date.parse(conversa.ultima_saudacao) : 0;
  // Piso de 1 h: intervalo 0 no banco fazia o bot mandar a boas-vindas a cada mensagem.
  const janelaMs = Math.max(cfg.intervalo_saudacao_horas, 1) * 3_600_000;
  const situacao = {
    pausado: pausadoAte > agora.getTime(),
    aberto: statusLoja.aberto,
    // Fechada: a ausência tem controle próprio (abaixo) e não conta como saudação, senão some a boas-vindas quando abre.
    saudouRecente: statusLoja.aberto && agora.getTime() - saudouEm < janelaMs,
    saudouHoje: agora.getTime() - saudouEm < 12 * 3_600_000,
    texto,
    iaAtiva,
    audio,
  };
  let decisao = decidir(situacao);
  let resposta: string | undefined;
  if (decisao && decisao !== "ia") {
    resposta = await textoAtivo(admin, empresaId, decisao.tipo);
    // Boas-vindas desligada: segue para o menu/IA como se já tivesse saudado.
    if (!resposta && decisao.tipo === "boas_vindas") {
      decisao = decidir({ ...situacao, saudouRecente: true, saudouHoje: true });
      if (decisao && decisao !== "ia") resposta = await textoAtivo(admin, empresaId, decisao.tipo);
    }
  }
  const vars = { ...variaveisEmpresa(empresa, origem), cliente: m.pushName ?? "" };
  if (decisao === "ia") resposta = await responderIA(admin, empresa, vars.horarios!, vars.link_cardapio!, texto);
  else if (resposta) resposta = preencher(resposta, vars);

  const ausencia = !!resposta && decisao !== null && decisao !== "ia" && decisao.tipo === "ausencia";
  const saudou = !!resposta && decisao !== null && decisao !== "ia" && decisao.saudacao && !ausencia;
  // Ausência: uma vez por contato por dia operacional (o insert é atômico, então duas mensagens juntas não duplicam).
  if (ausencia && !(await primeiraVez(admin, `ausencia:${empresaId}:${telefone}:${diaOperacional(agora, empresa.virada_dia ?? "05:00")}`))) {
    await salvarConversa({ ultimo_contato: agora.toISOString() });
    return;
  }
  // Duas mensagens chegando juntas: só quem reivindicar a saudação responde (senão saem duas boas-vindas).
  if (saudou) {
    await salvarConversa({ ultimo_contato: agora.toISOString() });
    const limite = new Date(agora.getTime() - janelaMs).toISOString();
    const { data: reivindicou, error } = await admin.from("bot_conversas").update({ ultima_saudacao: agora.toISOString() })
      .eq("empresa_id", empresaId).eq("telefone", telefone)
      .or(`ultima_saudacao.is.null,ultima_saudacao.lt."${limite}"`).select("id");
    if (error) throw new Error(`Não foi possível reivindicar a saudação: ${error.message}`);
    if (!reivindicou?.length) return;
  }
  try {
    if (resposta) await enviar(admin, conexao.instancia, telefone, resposta);
  } catch (e) {
    // Não chegou no cliente: devolve a saudação para a próxima mensagem dele receber a boas-vindas.
    if (saudou) await salvarConversa({ ultima_saudacao: conversa?.ultima_saudacao ?? null });
    throw e;
  }
  await salvarConversa({ ultimo_contato: agora.toISOString(), ...(saudou ? { ultima_saudacao: agora.toISOString() } : {}) });
}
