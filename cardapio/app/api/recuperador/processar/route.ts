import * as Sentry from "@sentry/nextjs";
import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { FIM_OFERTA, montarMensagem, textoOferta, type ConfigRecuperador, type Oferta } from "@/lib/recuperador";
import { numeroWhats, variantesWhats } from "@/lib/telefone";
import { brl } from "@/lib/tipos";
import { preencher, variaveisEmpresa } from "@/lib/whatsapp/mensagens";
import { numeroInexistente } from "@/lib/whatsapp/evolution";
import { CAMPOS_EMPRESA, enviar, textoAtivo } from "@/lib/whatsapp/servidor";
import { SITE_URL } from "@/lib/marca";

export const maxDuration = 120;

type Empresa = { empresa_id: string; instancia: string; slug: string; nome: string; enviados_hoje: number };
type Reserva = { envio_id: string; codigo: string; validade: string; telefone: string; nome: string | null } | null;

function autorizado(request: Request) {
  const secret = Buffer.from(process.env.CRON_SECRET ?? "");
  const recebido = Buffer.from(new URL(request.url).searchParams.get("secret") ?? "");
  return secret.length > 0 && recebido.length === secret.length && timingSafeEqual(secret, recebido);
}

function agoraCuiaba() {
  const p = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Cuiaba", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date());
  return `${p.find((x) => x.type === "hour")?.value}:${p.find((x) => x.type === "minute")?.value}`;
}

const aguardar = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function POST(request: Request) {
  if (!autorizado(request)) return NextResponse.json({ erro: "Não autorizado" }, { status: 401 });
  const admin = createAdminClient();
  const { data: empresas, error } = await admin.rpc("recuperador_empresas");
  if (error) {
    Sentry.captureException(error, { tags: { rota: "recuperador-processar" } });
    return NextResponse.json({ erro: error.message }, { status: 500 });
  }

  const resumo: { empresa_id: string; enviados: number; falhas: number }[] = [];
  const erros: string[] = [];
  for (const empresa of (empresas ?? []) as Empresa[]) {
    const { data: cfg, error: erroConfig } = await admin.from("recuperador_config").select("*")
      .eq("empresa_id", empresa.empresa_id).maybeSingle();
    if (erroConfig) {
      console.error("recuperador config:", erroConfig);
      erros.push(`${empresa.empresa_id}: falha ao carregar configuração`);
      Sentry.captureException(erroConfig, { tags: { rota: "recuperador-processar" } });
      continue;
    }
    if (!cfg) continue;
    const config = cfg as ConfigRecuperador;
    const horario = agoraCuiaba();
    if (horario < config.janela_inicio.slice(0, 5) || horario >= config.janela_fim.slice(0, 5)) continue;
    const disponiveis = Math.max(0, config.limite_dia - Number(empresa.enviados_hoje));
    const limite = Math.min(3, disponiveis);
    if (!limite) continue;

    const { data: elegiveis, error: erroElegiveis } = await admin.rpc("recuperador_elegiveis", {
      p_empresa: empresa.empresa_id, p_limite: limite,
    });
    if (erroElegiveis) {
      console.error("recuperador elegíveis:", erroElegiveis);
      erros.push(`${empresa.empresa_id}: falha ao buscar clientes elegíveis`);
      Sentry.captureException(erroElegiveis, { tags: { rota: "recuperador-processar" } });
      continue;
    }

    let enviados = 0;
    let falhas = 0;
    for (const [indice, candidato] of (elegiveis ?? []).entries()) {
      const { data, error: erroReserva } = await admin.rpc("recuperador_reservar", {
        p_empresa: empresa.empresa_id, p_cliente: candidato.cliente_id,
      });
      if (erroReserva) {
        console.error("recuperador reserva:", erroReserva);
        erros.push(`${empresa.empresa_id}: falha ao reservar envio`);
        Sentry.captureException(erroReserva, { tags: { rota: "recuperador-processar" } });
        falhas++;
        continue;
      }
      const reserva = data as Reserva;
      if (!reserva) continue;
      // O cupom vale 1 dia a mais que o anunciado (recuperador_reservar): anuncia o dia anterior para manter a urgência.
      const validade = new Date(Date.parse(reserva.validade) - 86_400_000).toLocaleDateString("pt-BR", { timeZone: "America/Cuiaba" });
      const texto = montarMensagem(config.mensagem || "Oi, {cliente}! Temos {oferta} para você no {empresa}. Use {cupom} até {validade}: {link_cardapio}", {
        cliente: reserva.nome || "tudo bem",
        empresa: empresa.nome,
        oferta: textoOferta(config.tipo_oferta as Oferta, Number(config.valor_oferta)),
        cupom: reserva.codigo,
        validade,
        link_cardapio: `${SITE_URL}/${empresa.slug}`,
      });

      try {
        await enviar(admin, empresa.instancia, reserva.telefone, texto);
        const { error: erroAtualizacao } = await admin.from("recuperador_envios")
          .update({ status: "enviado", enviado_em: new Date().toISOString(), erro: null })
          .eq("id", reserva.envio_id);
        if (erroAtualizacao) throw new Error(erroAtualizacao.message);
        enviados++;
      } catch (e) {
        falhas++;
        const inexistente = numeroInexistente(e);
        const mensagem = inexistente ? "Número sem WhatsApp" : e instanceof Error ? e.message.slice(0, 500) : "Falha desconhecida no envio";
        const { error: erroAtualizacao } = await admin.from("recuperador_envios")
          .update({ status: "falhou", erro: mensagem }).eq("id", reserva.envio_id);
        if (erroAtualizacao) console.error("recuperador marcar falha:", erroAtualizacao);
        if (inexistente) continue; // só este cliente: segue para o próximo
        console.error("recuperador envio:", e);
        Sentry.captureException(e, { tags: { rota: "recuperador-processar" } });
        break; // sessão caída falha todos: não gasta a vez dos próximos clientes nesta rodada
      }

      if (indice < (elegiveis?.length ?? 0) - 1) await aguardar(20_000 + Math.floor(Math.random() * 20_001));
    }
    resumo.push({ empresa_id: empresa.empresa_id, enviados, falhas });
  }
  const lembretes = await lembretesPontos(admin, erros);
  return NextResponse.json({ ok: erros.length === 0, empresas: resumo, lembretes, erros }, { status: erros.length ? 500 : 200 });
}

// Lembrete de pontos (migration 031): 1 cliente por loja a cada rodada, das 10h às 20h, com o texto "pontos_disponiveis".
async function lembretesPontos(admin: ReturnType<typeof createAdminClient>, erros: string[]) {
  const horario = agoraCuiaba();
  if (horario < "10:00" || horario >= "20:00") return 0;
  const { data: empresas, error } = await admin.from("empresas")
    .select(`${CAMPOS_EMPRESA}, fidelidade_pontos_resgate, fidelidade_valor_resgate, whatsapp_conexoes!inner(instancia, status)`)
    .eq("fidelidade_ativa", true).eq("ativo", true).eq("whatsapp_conexoes.status", "conectado");
  if (error) {
    erros.push(`lembrete de pontos: ${error.message}`);
    Sentry.captureException(error, { tags: { rota: "recuperador-processar" } });
    return 0;
  }
  let enviados = 0;
  for (const empresa of empresas ?? []) {
    try {
      if (!(await admin.rpc("empresa_liberada", { p_empresa: empresa.id })).data) continue;
      const texto = await textoAtivo(admin, empresa.id, "pontos_disponiveis");
      if (!texto) continue;
      const { data: clientes, error: erroReserva } = await admin.rpc("lembrete_pontos_reservar", { p_empresa: empresa.id, p_limite: 1 });
      if (erroReserva) throw erroReserva;
      for (const c of (clientes ?? []) as { cliente_id: string; nome: string | null; telefone: string; pontos: number }[]) {
        const numero = numeroWhats(c.telefone);
        if (!numero) continue;
        // Atendente conversando com o cliente (pausa do bot): não interrompe.
        const { data: pausa } = await admin.from("bot_conversas").select("telefone").eq("empresa_id", empresa.id)
          .in("telefone", variantesWhats(numero)).gt("pausado_ate", new Date().toISOString()).limit(1);
        if (pausa?.length) continue;
        const trocas = Math.floor(c.pontos / empresa.fidelidade_pontos_resgate);
        const mensagem = preencher(texto, {
          ...variaveisEmpresa(empresa, SITE_URL), cliente: c.nome?.split(" ")[0] ?? "",
          pontos: String(c.pontos), desconto_pontos: brl(trocas * Number(empresa.fidelidade_valor_resgate)),
        });
        try {
          await enviar(admin, (empresa.whatsapp_conexoes as unknown as { instancia: string }).instancia, numero, `${mensagem}\n\n${FIM_OFERTA}`);
          enviados++;
        } catch (e) {
          // Número sem WhatsApp: fica com a reserva (15 dias) para não travar a fila da loja; a próxima rodada pega outro cliente.
          if (numeroInexistente(e)) { console.warn("lembrete de pontos: número sem WhatsApp", c.cliente_id); continue; }
          // Outra falha (sessão caída): libera o cliente para a próxima rodada em vez de esperar 15 dias.
          await admin.from("clientes").update({ ultimo_lembrete_pontos: null }).eq("id", c.cliente_id);
          throw e;
        }
      }
    } catch (e) {
      console.error("lembrete de pontos:", e);
      erros.push(`${empresa.id}: falha no lembrete de pontos`);
      Sentry.captureException(e, { tags: { rota: "recuperador-processar" } });
    }
  }
  return enviados;
}
