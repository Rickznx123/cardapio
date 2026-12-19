import * as Sentry from "@sentry/nextjs";
import { after, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { numeroWhats, variantesWhats } from "@/lib/telefone";
import { type AdicionalPedido, brl, completouTroca, type StatusPedido, valoresItem } from "@/lib/tipos";
import { preencher, type TipoMensagem, variaveisEmpresa, variaveisPedido } from "@/lib/whatsapp/mensagens";
import { CAMPOS_EMPRESA, enviar, primeiraVez, secretOk, textoAtivo } from "@/lib/whatsapp/servidor";
import { SITE_URL } from "@/lib/marca";

type Pedido = {
  id: string; empresa_id: string; status: StatusPedido; tipo: string; origem: string;
  cliente_telefone: string | null; cancelamento_motivo: string | null; cliente_id: string | null; pontos_ganhos?: number;
};
type Payload = { type: "INSERT" | "UPDATE" | "DELETE"; record: Pedido | null; old_record: Pedido | null };
type ItemPedido = { nome: string; preco: number; quantidade: number; ponto_carne: string | null; observacao: string | null; adicionais: AdicionalPedido[] | null };

// Aviso a mandar para a mudança de status (só web/balcão com telefone; mesa nunca).
function avisoDe({ type, record: p, old_record: antes }: Payload): TipoMensagem | null {
  if (!p || p.tipo === "mesa" || (p.origem !== "web" && p.origem !== "balcao") || !numeroWhats(p.cliente_telefone)) return null;
  if (type === "INSERT") return p.status === "novo" ? "pedido_recebido" : null;
  if (type !== "UPDATE" || antes?.status === p.status) return null;
  if (p.status === "preparo") return "pedido_preparo";
  if (p.status === "saiu") return "pedido_saiu";
  if (p.status === "pronto") return p.tipo === "retirada" ? "pedido_pronto_retirada" : "pedido_pronto_entrega";
  if (p.status === "entregue") return "pedido_entregue";
  if (p.status === "cancelado") return "pedido_cancelado";
  return null;
}

// Supabase Database Webhook (insert/update em pedidos) → aviso no WhatsApp do cliente.
export async function POST(request: Request) {
  if (!secretOk(request)) return NextResponse.json({ erro: "Não autorizado" }, { status: 401 });
  const payload = (await request.json().catch(() => null)) as Payload | null;
  const tipo = payload && avisoDe(payload);
  // Pontos: este update acabou de creditar os pontos do pedido (pontos_ganhos saiu de 0).
  const ganhou = !!payload?.record && payload.type === "UPDATE" && !!payload.record.cliente_id
    && Number(payload.record.pontos_ganhos) > 0 && !Number(payload.old_record?.pontos_ganhos)
    && !!numeroWhats(payload.record.cliente_telefone);
  if (!tipo && !ganhou) return NextResponse.json({ ok: true });
  const origem = SITE_URL;

  after(async () => {
    try {
      // Status primeiro, pontos depois: na entrega o cliente recebe "entregue" e em seguida o aviso dos pontos.
      if (tipo) await avisarStatus(payload!.record!, tipo, origem);
      if (ganhou) await avisarPontos(payload!.record!, origem);
    } catch (e) {
      console.error("whatsapp pedido:", e);
      Sentry.captureException(e, { tags: { rota: "whatsapp-pedido" } });
    }
  });
  return NextResponse.json({ ok: true });
}

// Instância da loja se pode mandar aviso agora: WhatsApp conectado, loja liberada e atendente não está conversando (pausa).
async function instanciaLivre(admin: ReturnType<typeof createAdminClient>, empresaId: string, telefone: string) {
  const { data: conexao } = await admin.from("whatsapp_conexoes").select("instancia")
    .eq("empresa_id", empresaId).eq("status", "conectado").maybeSingle();
  if (!conexao || !(await admin.rpc("empresa_liberada", { p_empresa: empresaId })).data) return null;
  const { data: pausa } = await admin.from("bot_conversas").select("telefone").eq("empresa_id", empresaId)
    .in("telefone", variantesWhats(numeroWhats(telefone)!)).gt("pausado_ate", new Date().toISOString()).limit(1);
  return pausa?.length ? null : (conexao.instancia as string);
}

// Avisa só quando o ganho deste pedido completou mais uma troca (ex.: passou de 100 pontos).
async function avisarPontos(pedido: Pedido, origem: string) {
  const admin = createAdminClient();
  const [{ data: cliente }, { data: empresa }] = await Promise.all([
    admin.from("clientes").select("nome, telefone, pontos").eq("id", pedido.cliente_id!).single(),
    admin.from("empresas").select(`${CAMPOS_EMPRESA}, fidelidade_ativa, fidelidade_pontos_resgate, fidelidade_valor_resgate`)
      .eq("id", pedido.empresa_id).single(),
  ]);
  if (!cliente || !empresa?.fidelidade_ativa) return;
  if (!completouTroca(cliente.pontos, Number(pedido.pontos_ganhos), empresa.fidelidade_pontos_resgate)) return;
  const texto = await textoAtivo(admin, pedido.empresa_id, "pontos_disponiveis");
  if (!texto) return;
  const instancia = await instanciaLivre(admin, pedido.empresa_id, pedido.cliente_telefone!);
  if (!instancia || !(await primeiraVez(admin, `pontos:${pedido.id}`))) return;
  const trocas = Math.floor(cliente.pontos / empresa.fidelidade_pontos_resgate);
  const mensagem = preencher(texto, {
    ...variaveisEmpresa(empresa, origem), cliente: cliente.nome?.split(" ")[0] ?? "",
    pontos: String(cliente.pontos), desconto_pontos: brl(trocas * Number(empresa.fidelidade_valor_resgate)),
  });
  await enviar(admin, instancia, numeroWhats(pedido.cliente_telefone)!, mensagem);
}

async function avisarStatus({ id, empresa_id, status }: Pedido, tipo: TipoMensagem, origem: string) {
  const admin = createAdminClient();
  const { data: conexao } = await admin.from("whatsapp_conexoes").select("instancia")
    .eq("empresa_id", empresa_id).eq("status", "conectado").maybeSingle();
  const texto = conexao && (await textoAtivo(admin, empresa_id, tipo));
  if (!texto || !(await primeiraVez(admin, `pedido:${id}:${status}`))) return;
  // Relê o pedido: no INSERT o total ainda é 0 (as RPCs gravam o total logo depois).
  const [{ data: p }, { data: empresa }] = await Promise.all([
    admin.from("pedidos").select("id, numero, subtotal, taxa_entrega, desconto, total, cliente_nome, cliente_telefone, cancelamento_motivo, pedido_itens(nome, preco, quantidade, ponto_carne, observacao, adicionais)").eq("id", id).single(),
    admin.from("empresas").select(CAMPOS_EMPRESA).eq("id", empresa_id).single(),
  ]);
  if (!p || !empresa || !(await admin.rpc("empresa_liberada", { p_empresa: empresa_id })).data) return;
  // Atendente conversando com o cliente (pausa do bot): o aviso automático não interrompe.
  // Menos a confirmação: pedido manual nasce dessa conversa, e o cliente precisa receber a comanda.
  const { data: pausa } = await admin.from("bot_conversas").select("telefone").eq("empresa_id", empresa_id)
    .in("telefone", variantesWhats(numeroWhats(p.cliente_telefone)!)).gt("pausado_ate", new Date().toISOString()).limit(1);
  if (pausa?.length && tipo !== "pedido_recebido") return;
  const vars = { ...variaveisEmpresa(empresa, origem), ...variaveisPedido(p, empresa.slug, origem) };
  const resumoItens = tipo === "pedido_recebido"
    ? (p.pedido_itens as ItemPedido[]).flatMap((i) => [
      `${i.quantidade}x ${i.nome}${i.ponto_carne ? ` (ponto: ${i.ponto_carne})` : ""}${i.observacao ? ` — ${i.observacao}` : ""} — ${brl(valoresItem(i).base)}`,
      ...valoresItem(i).extras.map((e) => `   ${e.texto} — ${brl(e.valor)}`),
    ]).concat([
      "",
      `Subtotal: ${brl(p.subtotal)}`,
      ...(Number(p.desconto) > 0 ? [`Desconto: -${brl(p.desconto)}`] : []),
      ...(Number(p.taxa_entrega) > 0 ? [`Taxa de entrega: ${brl(p.taxa_entrega)}`] : []),
      `*Total: ${brl(p.total)}*`,
    ]).join("\n")
    : "";
  const motivo = tipo === "pedido_cancelado" && p.cancelamento_motivo
    ? `\n\nMotivo: ${p.cancelamento_motivo}`
    : "";
  const mensagem = preencher(texto, vars) + (resumoItens ? `\n\nItens:\n${resumoItens}` : "") + motivo;
  await enviar(admin, conexao.instancia, numeroWhats(p.cliente_telefone)!, mensagem);
}
