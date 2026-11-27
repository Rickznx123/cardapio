// Marca e contato comercial: trocar aqui.
export const PRODUTO = "Ascent Cardápio";
export const DOMINIO = "cardapio.ascentstudio.com.br";
// Vem do build (NEXT_PUBLIC_ entra no bundle): a imagem de teste usa o domínio de teste; sem a variável, produção.
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || `https://${DOMINIO}`).replace(/\/$/, "");
export const PRODUCAO = SITE_URL === `https://${DOMINIO}`;
// WhatsApp de vendas com DDI + DDD, só dígitos.
export const WHATSAPP_VENDAS = "5566992402445";

export const linkVendas = (mensagem = `Olá! Quero saber mais sobre o ${PRODUTO}.`) =>
  `https://wa.me/${WHATSAPP_VENDAS}?text=${encodeURIComponent(mensagem)}`;
