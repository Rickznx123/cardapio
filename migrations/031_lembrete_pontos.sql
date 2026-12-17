-- Lembrete de pontos: cliente com pontos para trocar, 7 dias sem pedir, recebe o texto "pontos_disponiveis" com o link.
-- Roda na rotina do recuperador (/api/recuperador/processar, a cada 10 min). No máx. 1 a cada 15 dias por cliente e 20 por loja/dia.
alter table clientes add column if not exists ultimo_lembrete_pontos timestamptz;

-- Reserva (marca como lembrado) e devolve quem recebe agora. skip locked: duas rodadas juntas não pegam o mesmo cliente.
create or replace function public.lembrete_pontos_reservar(p_empresa uuid, p_limite integer)
returns table (cliente_id uuid, nome text, telefone text, pontos integer)
language plpgsql security definer set search_path = public
as $$
#variable_conflict use_column
declare
  v_hoje bigint;
begin
  select count(*) into v_hoje from clientes
  where empresa_id = p_empresa
    and ultimo_lembrete_pontos >= (date_trunc('day', now() at time zone 'America/Cuiaba') at time zone 'America/Cuiaba');

  return query
  update clientes c set ultimo_lembrete_pontos = now()
  where c.id in (
    select c2.id from clientes c2 join empresas e on e.id = c2.empresa_id
    where c2.empresa_id = p_empresa and e.fidelidade_ativa and not c2.optout_ofertas
      and c2.pontos >= e.fidelidade_pontos_resgate
      and c2.ultimo_pedido < now() - interval '7 days'
      and (c2.ultimo_lembrete_pontos is null or c2.ultimo_lembrete_pontos < now() - interval '15 days')
    order by c2.pontos desc
    limit greatest(least(p_limite, 20 - v_hoje), 0)
    for update of c2 skip locked)
  returning c.id, c.nome, c.telefone, c.pontos;
end;
$$;
revoke all on function public.lembrete_pontos_reservar(uuid, integer) from public, anon, authenticated;
grant execute on function public.lembrete_pontos_reservar(uuid, integer) to service_role;
