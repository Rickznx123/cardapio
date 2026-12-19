import type { TipoMensagem } from "./mensagens";

// Menu numérico da boas-vindas.
export const OPCOES: Record<string, TipoMensagem> = { 1: "fazer_pedido", 2: "horarios", 3: "informacoes", 4: "promocoes" };

export type Decisao = { tipo: TipoMensagem; saudacao: boolean } | "ia" | null;

// O que responder a uma mensagem do cliente. `saudacao`: conta como saudação (zera o intervalo).
// `audio`: mensagem de voz. Sem IA não dá para entender: responde com a boas-vindas (menu).
export function decidir(c: {
  pausado: boolean; aberto: boolean; saudouRecente: boolean; saudouHoje: boolean; texto: string; iaAtiva: boolean; audio?: boolean;
}): Decisao {
  // Loja respondeu há pouco: bot quieto, menos a 1ª boas-vindas do dia (leva o cardápio mesmo se a loja escreveu antes).
  if (c.pausado) return c.aberto && !c.saudouHoje && !c.saudouRecente ? { tipo: "boas_vindas", saudacao: true } : null;
  // Loja fechada: só a ausência, no máximo uma vez por intervalo de saudação (não responde cada mensagem).
  if (!c.aberto) return c.saudouRecente ? null : { tipo: "ausencia", saudacao: true };
  if (!c.saudouRecente || (c.audio && !c.iaAtiva)) return { tipo: "boas_vindas", saudacao: true };
  const texto = c.texto.trim();
  const opcao = OPCOES[texto.length <= 3 ? texto.replace(/\D/g, "") : ""]; // "1", "1." ou "1️⃣"
  if (opcao) return { tipo: opcao, saudacao: false };
  return c.iaAtiva && texto ? "ia" : null;
}
