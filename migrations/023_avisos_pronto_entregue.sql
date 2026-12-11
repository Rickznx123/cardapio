-- Avisos de WhatsApp para pedido pronto (entrega) e entregue.
alter table bot_mensagens drop constraint bot_mensagens_tipo_check;
alter table bot_mensagens add constraint bot_mensagens_tipo_check check (tipo in (
  'boas_vindas', 'fazer_pedido', 'ausencia', 'horarios', 'promocoes', 'informacoes',
  'pedido_recebido', 'pedido_preparo', 'pedido_saiu', 'pedido_pronto_retirada', 'pedido_pronto_entrega',
  'pedido_entregue', 'pedido_cancelado'));

-- Lojas já conectadas ganham os textos padrão (iguais a lib/whatsapp/mensagens.ts).
insert into bot_mensagens (empresa_id, tipo, texto)
select distinct empresa_id, t.tipo, t.texto from bot_mensagens,
  (values ('pedido_pronto_entrega', 'Seu pedido *#{numero_pedido}* está pronto e já vai sair para entrega! 🍔'),
          ('pedido_entregue', 'Seu pedido *#{numero_pedido}* foi entregue. Obrigado pela preferência! 😋')) as t(tipo, texto)
on conflict do nothing;
