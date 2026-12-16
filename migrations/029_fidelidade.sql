-- Programa de fidelidade: o cliente ganha pontos por real gasto e troca blocos de pontos por desconto em reais.
-- Ganha quando o pedido (web/balcão com telefone) fica entregue ou pago; cancelar devolve os usados e tira os ganhos.
-- Pontos não vencem. Saldo em clientes.pontos, só alterado pelo banco (triggers e RPC).

alter table empresas
  add column if not exists fidelidade_ativa           boolean       not null default false,
  add column if not exists fidelidade_pontos_por_real numeric(6,2)  not null default 1   check (fidelidade_pontos_por_real > 0),
  add column if not exists fidelidade_pontos_resgate  integer       not null default 100 check (fidelidade_pontos_resgate > 0),
  add column if not exists fidelidade_valor_resgate   numeric(10,2) not null default 10  check (fidelidade_valor_resgate > 0);

alter table clientes add column if not exists pontos integer not null default 0 check (pontos >= 0);

-- pedidos.desconto continua sendo o desconto total (cupom + pontos): totais, relatórios e caixa seguem certos.
alter table pedidos
  add column if not exists pontos_usados   integer       not null default 0,
  add column if not exists desconto_pontos numeric(10,2) not null default 0,
  add column if not exists pontos_ganhos   integer       not null default 0;

-- Equipe (update direto via API) não mexe nas colunas de pontos; só as funções do banco (rodam como dono).
create or replace function public._pedido_pontos_protegidos()
returns trigger
language plpgsql set search_path = public
as $$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      new.pontos_usados := 0; new.desconto_pontos := 0; new.pontos_ganhos := 0;
    else
      new.pontos_usados := old.pontos_usados; new.desconto_pontos := old.desconto_pontos; new.pontos_ganhos := old.pontos_ganhos;
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists pedidos_pontos_1_protege on pedidos;
create trigger pedidos_pontos_1_protege before insert or update on pedidos
  for each row execute function public._pedido_pontos_protegidos();

-- Ganha ao ficar entregue ou pago (uma vez); cancelado devolve os usados e tira os ganhos (uma vez: zera as colunas).
create or replace function public._pedido_fidelidade()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_emp   empresas%rowtype;
  v_ganho integer;
begin
  if new.cliente_id is null then return new; end if;

  if new.status = 'cancelado' then
    if old.status <> 'cancelado' and (new.pontos_usados > 0 or new.pontos_ganhos > 0) then
      update clientes set pontos = greatest(pontos - new.pontos_ganhos, 0) + new.pontos_usados where id = new.cliente_id;
      new.pontos_usados := 0;
      new.pontos_ganhos := 0;
    end if;
    return new;
  end if;

  if new.pontos_ganhos = 0 and not new.aceite_pendente and (new.status = 'entregue' or new.pago) then
    select * into v_emp from empresas where id = new.empresa_id;
    if v_emp.fidelidade_ativa then
      v_ganho := floor(greatest(new.total - new.taxa_entrega, 0) * v_emp.fidelidade_pontos_por_real);
      if v_ganho > 0 then
        update clientes set pontos = pontos + v_ganho where id = new.cliente_id;
        new.pontos_ganhos := v_ganho;
      end if;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public._pedido_fidelidade() from public, anon, authenticated;
drop trigger if exists pedidos_pontos_2_fidelidade on pedidos;
create trigger pedidos_pontos_2_fidelidade before update on pedidos
  for each row execute function public._pedido_fidelidade();

-- Resgate na criação do pedido: usa o máximo de blocos que cabe no saldo e no subtotal (já com o cupom).
create or replace function public._resgatar_pontos(p_pedido uuid)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_ped    pedidos%rowtype;
  v_emp    empresas%rowtype;
  v_saldo  integer;
  v_blocos integer;
  v_valor  numeric(10,2);
begin
  select * into v_ped from pedidos where id = p_pedido for update;
  select * into v_emp from empresas where id = v_ped.empresa_id;
  if not v_emp.fidelidade_ativa then raise exception 'O programa de pontos está desativado'; end if;
  if v_ped.cliente_id is null then raise exception 'Informe o telefone para usar seus pontos'; end if;

  select pontos into v_saldo from clientes where id = v_ped.cliente_id for update;
  v_blocos := least(v_saldo / v_emp.fidelidade_pontos_resgate,
                    floor((v_ped.subtotal - v_ped.desconto) / v_emp.fidelidade_valor_resgate)::integer);
  if v_blocos < 1 then raise exception 'Pontos insuficientes para este pedido'; end if;
  v_valor := v_blocos * v_emp.fidelidade_valor_resgate;

  update clientes set pontos = pontos - v_blocos * v_emp.fidelidade_pontos_resgate where id = v_ped.cliente_id;
  update pedidos set pontos_usados = v_blocos * v_emp.fidelidade_pontos_resgate, desconto_pontos = v_valor,
                     desconto = desconto + v_valor, total = total - v_valor
  where id = p_pedido;
end;
$$;
revoke all on function public._resgatar_pontos(uuid) from public, anon, authenticated;

-- Mesmo corpo da 018 + p_usar_pontos.
drop function if exists public.criar_pedido_publico(text, tipo_pedido, jsonb, text, text, forma_pagamento, text, uuid, text, numeric, text);
create or replace function public.criar_pedido_publico(
  p_slug             text,
  p_tipo             tipo_pedido,
  p_itens            jsonb,
  p_cliente_nome     text,
  p_cliente_telefone text,
  p_forma_pagamento  forma_pagamento,
  p_endereco         text default null,
  p_bairro_id        uuid default null,
  p_observacao       text default null,
  p_troco_para       numeric default null,
  p_cupom            text default null,
  p_usar_pontos      boolean default false
)
returns json
language plpgsql security definer set search_path = public
as $$
declare
  v_emp empresas%rowtype;
  v_pedido json;
  v_id uuid;
begin
  select * into v_emp from empresas where slug = p_slug and ativo;
  if not found then raise exception 'Empresa não encontrada'; end if;
  if not coalesce((public.status_loja(v_emp.id) ->> 'aberto')::boolean, false) then
    raise exception 'Loja fechada no momento. Confira os horários de funcionamento.';
  end if;
  if p_forma_pagamento is null then raise exception 'Informe a forma de pagamento'; end if;
  if p_tipo = 'entrega' and not v_emp.aceita_entrega then raise exception 'Empresa não faz entrega'; end if;
  if p_tipo = 'retirada' and not v_emp.aceita_retirada then raise exception 'Empresa não aceita retirada'; end if;

  v_pedido := _criar_pedido_externo(v_emp.id, p_tipo, p_itens, p_cliente_nome, p_cliente_telefone, p_endereco,
                                    p_bairro_id, p_observacao, p_forma_pagamento, p_troco_para, 'web', true, p_cupom);
  v_id := (v_pedido ->> 'id')::uuid;
  if p_usar_pontos then
    perform _resgatar_pontos(v_id);
    select json_build_object('id', id, 'numero', numero, 'subtotal', subtotal, 'taxa_entrega', taxa_entrega,
                             'desconto', desconto, 'total', total, 'pontos_usados', pontos_usados)
    into v_pedido from pedidos where id = v_id;
  end if;
  if p_tipo in ('entrega', 'retirada') then
    update pedidos set status = 'novo', aceite_pendente = true where id = v_id;
  end if;
  return v_pedido;
end;
$$;
grant execute on function public.criar_pedido_publico(text, tipo_pedido, jsonb, text, text, forma_pagamento, text, uuid, text, numeric, text, boolean)
  to anon, authenticated;

-- Checkout: regras do programa e saldo do telefone (saldo 0 se ainda não é cliente). Null se o programa estiver desligado.
create or replace function public.fidelidade_cliente(p_empresa_id uuid, p_telefone text)
returns json
language sql stable security definer set search_path = public
as $$
  select json_build_object(
    'pontos_por_real', e.fidelidade_pontos_por_real, 'pontos_resgate', e.fidelidade_pontos_resgate,
    'valor_resgate', e.fidelidade_valor_resgate,
    'saldo', coalesce((select c.pontos from clientes c
                       where c.empresa_id = e.id and c.telefone = normalizar_telefone(p_telefone)), 0))
  from empresas e
  where e.id = p_empresa_id and e.fidelidade_ativa and empresa_liberada(e.id);
$$;
grant execute on function public.fidelidade_cliente(uuid, text) to anon, authenticated;

-- Confirmação do pedido: mesmo corpo da 027 + pontos usados e desconto deles.
create or replace function public.ver_pedido_publico(p_slug text, p_id uuid)
returns json
language sql stable security definer set search_path = public
as $$
  select json_build_object(
    'numero', p.numero, 'tipo', p.tipo,
    'status', case when p.aceite_pendente then 'aguardando_aceite' else p.status::text end,
    'bairro_nome', p.bairro_nome,
    'taxa', p.taxa_entrega, 'subtotal', p.subtotal, 'total', p.total, 'created_at', p.created_at,
    'forma_pagamento', p.forma_pagamento, 'troco_para', p.troco_para, 'pago', p.pago,
    'desconto', p.desconto, 'cupom', (select codigo from cupons where id = p.cupom_id),
    'pontos_usados', p.pontos_usados, 'desconto_pontos', p.desconto_pontos,
    'itens', coalesce((
      select json_agg(json_build_object('nome', i.nome, 'preco', i.preco,
                                        'quantidade', i.quantidade, 'observacao', i.observacao,
                                        'ponto_carne', i.ponto_carne, 'adicionais', i.adicionais))
      from pedido_itens i where i.pedido_id = p.id
    ), '[]'::json)
  )
  from pedidos p join empresas e on e.id = p.empresa_id
  where p.id = p_id and e.slug = p_slug and p.tipo <> 'mesa';
$$;
