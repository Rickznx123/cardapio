-- fechar_comanda passa a finalizar (status 'entregue') os pedidos da mesa, além de marcar como pagos.
-- Antes ficavam 'novo' e o painel os mostrava para sempre na aba Mesas.
create or replace function public.fechar_comanda(p_comanda_id uuid, p_forma_pagamento forma_pagamento)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_com comandas%rowtype;
begin
  select * into v_com from comandas where id = p_comanda_id for update;
  if not found then raise exception 'Comanda não encontrada'; end if;
  if not e_membro(v_com.empresa_id, '{dono,caixa}') then raise exception 'Sem permissão'; end if;
  if v_com.status <> 'aberta' then raise exception 'Comanda já fechada'; end if;
  if p_forma_pagamento is null then raise exception 'Informe a forma de pagamento'; end if;

  update pedidos set pago = true, pago_em = now(), forma_pagamento = p_forma_pagamento
  where comanda_id = p_comanda_id and status <> 'cancelado' and not pago;

  -- Mesa fechada = pedidos finalizados; senão ficam "novo" para sempre na fila do painel.
  update pedidos set status = 'entregue'
  where comanda_id = p_comanda_id and status not in ('cancelado', 'entregue');

  update comandas set status = 'fechada', fechada_em = now() where id = p_comanda_id;
end;
$$;
grant execute on function public.fechar_comanda(uuid, forma_pagamento) to authenticated;

-- Limpa os pedidos que já ficaram presos em mesas fechadas.
update pedidos p set status = 'entregue'
from comandas c
where c.id = p.comanda_id and c.status = 'fechada'
  and p.status not in ('cancelado', 'entregue');
