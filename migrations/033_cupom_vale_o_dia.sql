-- Cupom do recuperador passa a valer até o fim do dia seguinte ao que a mensagem mostra (America/Cuiaba): 1 dia de folga sem avisar.
-- Antes valia até a mesma hora do envio: "até 23/12" vencia às 10h do dia 23. Rodar uma vez só (o update estende de novo).
begin;

create or replace function public.recuperador_reservar(p_empresa uuid, p_cliente uuid)
returns json
language plpgsql security definer set search_path = public
as $$
declare
  v_cfg      recuperador_config%rowtype;
  v_cli      clientes%rowtype;
  v_codigo   text;
  v_cupom    uuid;
  v_envio    uuid;
  v_validade timestamptz;
  v_enviados bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_empresa::text, 0));
  select * into v_cfg from recuperador_config where empresa_id = p_empresa and ativo;
  if not found then return null; end if;
  if not exists (
    select 1 from empresas e
    join whatsapp_conexoes w on w.empresa_id = e.id and w.status = 'conectado'
    where e.id = p_empresa and e.ativo and empresa_liberada(e.id)
  ) then return null; end if;
  if (now() at time zone 'America/Cuiaba')::time < v_cfg.janela_inicio
     or (now() at time zone 'America/Cuiaba')::time >= v_cfg.janela_fim then
    return null;
  end if;
  select count(*) into v_enviados from recuperador_envios
  where empresa_id = p_empresa and status <> 'falhou'
    and enviado_em >= (date_trunc('day', now() at time zone 'America/Cuiaba') at time zone 'America/Cuiaba');
  if v_enviados >= v_cfg.limite_dia then return null; end if;
  select * into v_cli from clientes where id = p_cliente and empresa_id = p_empresa for update;
  if not found or v_cli.optout_ofertas or v_cli.total_pedidos < 1
     or v_cli.ultimo_pedido >= now() - make_interval(days => v_cfg.dias_sem_comprar)
     or (v_cli.ultimo_recuperador_em is not null and v_cli.ultimo_recuperador_em >= now() - make_interval(days => v_cfg.intervalo_dias))
  then
    return null;
  end if;

  -- Vale até o fim do dia SEGUINTE ao que a mensagem mostra (folga sem avisar; a rota mostra validade - 1 dia).
  v_validade := (((now() at time zone 'America/Cuiaba')::date + v_cfg.validade_dias + 2)::timestamp at time zone 'America/Cuiaba') - interval '1 second';
  loop
    v_codigo := 'VOLTA' || upper(substr(md5(gen_random_uuid()::text), 1, 5));
    begin
      insert into cupons (empresa_id, codigo, tipo, valor, pedido_minimo, validade, usos_max, cliente_id, origem)
      values (p_empresa, v_codigo, v_cfg.tipo_oferta, v_cfg.valor_oferta, v_cfg.pedido_minimo, v_validade, 1, p_cliente, 'recuperador')
      returning id into v_cupom;
      exit;
    exception when unique_violation then
      -- código já existe: sorteia outro
    end;
  end loop;

  insert into recuperador_envios (empresa_id, cliente_id, cupom_id) values (p_empresa, p_cliente, v_cupom)
  returning id into v_envio;
  update clientes set ultimo_recuperador_em = now() where id = p_cliente;

  return json_build_object('envio_id', v_envio, 'codigo', v_codigo, 'validade', v_validade,
                           'telefone', v_cli.telefone, 'nome', v_cli.nome);
end;
$$;
-- Cupons já enviados e não usados: estende até o fim do dia seguinte ao que a mensagem mostrou (inclui os vencidos ontem e hoje).
update cupons
set validade = (((validade at time zone 'America/Cuiaba')::date + 2)::timestamp at time zone 'America/Cuiaba') - interval '1 second'
where origem = 'recuperador' and usos < usos_max
  and (validade at time zone 'America/Cuiaba')::date >= (now() at time zone 'America/Cuiaba')::date - 1;

commit;
