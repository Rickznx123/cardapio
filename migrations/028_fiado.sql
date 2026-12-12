-- Fiado: pedido lançado na conta do cliente (fica não pago até ele acertar).
-- Lançar e receber são updates do dono/caixa (policy "caixa atualiza pedidos"); receber passa pelo trigger
-- pedidos_caixa como qualquer pagamento (exige caixa aberto e entra no caixa do dia em que foi recebido).
alter table pedidos add column if not exists fiado boolean not null default false;
create index if not exists pedidos_fiado_aberto on pedidos (empresa_id, cliente_id) where fiado and not pago;
