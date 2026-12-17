-- Aviso de WhatsApp "pontos para trocar": mandado quando um pedido completa mais uma troca do programa de fidelidade.
alter table bot_mensagens drop constraint bot_mensagens_tipo_check;
alter table bot_mensagens add constraint bot_mensagens_tipo_check check (tipo in (
  'boas_vindas', 'fazer_pedido', 'ausencia', 'horarios', 'promocoes', 'informacoes',
  'pedido_recebido', 'pedido_preparo', 'pedido_saiu', 'pedido_pronto_retirada', 'pedido_pronto_entrega',
  'pedido_entregue', 'pedido_cancelado', 'pontos_disponiveis'));

-- Lojas já conectadas ganham o texto padrão (igual a lib/whatsapp/mensagens.ts).
insert into bot_mensagens (empresa_id, tipo, texto)
select distinct empresa_id, 'pontos_disponiveis',
  '🎉 {cliente}, você já tem *{pontos} pontos* no *{empresa}*! Dá pra trocar por *{desconto_pontos}* de desconto no próximo pedido: {link_cardapio}'
from bot_mensagens
on conflict do nothing;
