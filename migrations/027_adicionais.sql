-- Adicionais pagos (ex.: "Adicionais hambúrguer": Bacon R$ 6, Queijo R$ 6). Opcionais: o cliente marca quantos quiser.
-- Cada item aponta para no máximo um grupo. O preço do adicional é somado ao preço unitário em pedido_itens.preco
-- (totais, relatórios e caixa seguem certos sem mudança); pedido_itens.adicionais guarda o retrato [{nome, preco}].

create table if not exists grupos_adicionais (
  id          uuid primary key default gen_random_uuid(),
  empresa_id  uuid not null references empresas(id) on delete cascade,
  nome        text not null check (length(trim(nome)) between 1 and 60),
  created_at  timestamptz not null default now()
);
create index if not exists grupos_adicionais_empresa on grupos_adicionais (empresa_id);

create table if not exists adicionais (
  id          uuid primary key default gen_random_uuid(),
  empresa_id  uuid not null references empresas(id) on delete cascade,
  grupo_id    uuid not null references grupos_adicionais(id) on delete cascade,
  nome        text not null check (length(trim(nome)) between 1 and 60),
  preco       numeric(10,2) not null default 0 check (preco >= 0),
  disponivel  boolean not null default true,
  ordem       integer not null default 0
);
create index if not exists adicionais_grupo on adicionais (grupo_id, ordem);

alter table itens add column if not exists grupo_adicional_id uuid references grupos_adicionais(id) on delete set null;
alter table pedido_itens add column if not exists adicionais jsonb;

alter table grupos_adicionais enable row level security;
alter table adicionais        enable row level security;
drop policy if exists "publico le grupos adicionais" on grupos_adicionais;
drop policy if exists "dono gerencia grupos adicionais" on grupos_adicionais;
drop policy if exists "publico le adicionais" on adicionais;
drop policy if exists "dono gerencia adicionais" on adicionais;
create policy "publico le grupos adicionais"    on grupos_adicionais for select using (true);
create policy "dono gerencia grupos adicionais" on grupos_adicionais for all
  using (e_membro(empresa_id, '{dono}')) with check (e_membro(empresa_id, '{dono}'));
create policy "publico le adicionais"           on adicionais for select using (true);
create policy "dono gerencia adicionais"        on adicionais for all
  using (e_membro(empresa_id, '{dono}')) with check (e_membro(empresa_id, '{dono}'));

-- Adicional e grupo da mesma empresa (o item aponta só para grupo da própria empresa).
create or replace function public._adicional_mesma_empresa()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if tg_table_name = 'adicionais' then
    if not exists (select 1 from grupos_adicionais where id = new.grupo_id and empresa_id = new.empresa_id) then
      raise exception 'Grupo de adicionais inválido';
    end if;
  elsif new.grupo_adicional_id is not null
    and not exists (select 1 from grupos_adicionais where id = new.grupo_adicional_id and empresa_id = new.empresa_id) then
    raise exception 'Grupo de adicionais inválido';
  end if;
  return new;
end $$;
drop trigger if exists adicionais_mesma_empresa on adicionais;
create trigger adicionais_mesma_empresa before insert or update of grupo_id, empresa_id on adicionais
  for each row execute function _adicional_mesma_empresa();
drop trigger if exists itens_grupo_mesma_empresa on itens;
create trigger itens_grupo_mesma_empresa before insert or update of grupo_adicional_id, empresa_id on itens
  for each row execute function _adicional_mesma_empresa();

-- p_itens = [{item_id, quantidade, observacao, ponto_carne, adicionais: [adicional_id, ...]}]. Preço só do banco.
create or replace function public._adicionar_itens(p_pedido uuid, p_empresa uuid, p_itens jsonb)
returns numeric
language plpgsql security definer set search_path = public
as $$
declare
  v_el jsonb;
  v_item public.itens%rowtype;
  v_qtd integer;
  v_ponto text;
  v_sub numeric(10,2) := 0;
  v_pendente boolean;
  v_ids uuid[];
  v_extra numeric(10,2);
  v_snap jsonb;
  v_achados integer;
begin
  if p_itens is null or jsonb_array_length(p_itens) = 0 then
    raise exception 'Pedido sem itens';
  end if;

  for v_el in select * from jsonb_array_elements(p_itens) loop
    v_qtd := coalesce((v_el->>'quantidade')::integer, 1);
    if v_qtd <= 0 then raise exception 'Quantidade inválida'; end if;

    select * into v_item from public.itens
    where id = (v_el->>'item_id')::uuid and empresa_id = p_empresa;
    if not found then raise exception 'Item não encontrado'; end if;
    if not v_item.disponivel then raise exception 'Item esgotado: %', v_item.nome; end if;

    v_ponto := nullif(trim(v_el->>'ponto_carne'), '');
    if v_item.ponto_carne_ativo then
      if cardinality(v_item.ponto_carne_opcoes) = 0 then
        raise exception 'Configure as opções de ponto da carne para: %', v_item.nome;
      end if;
      if v_item.ponto_carne_obrigatorio and v_ponto is null then
        raise exception 'Escolha o ponto da carne para: %', v_item.nome;
      end if;
      if v_ponto is not null and not (v_ponto = any(v_item.ponto_carne_opcoes)) then
        raise exception 'Ponto da carne inválido para: %', v_item.nome;
      end if;
    else
      v_ponto := null;
    end if;

    -- Adicionais: só do grupo do item, disponíveis; repetidos contam uma vez.
    select coalesce(array_agg(distinct x::uuid), '{}') into v_ids
    from jsonb_array_elements_text(case when jsonb_typeof(v_el->'adicionais') = 'array' then v_el->'adicionais' else '[]' end) x;
    v_extra := 0; v_snap := null;
    if cardinality(v_ids) > 0 then
      if v_item.grupo_adicional_id is null then raise exception 'Este item não tem adicionais: %', v_item.nome; end if;
      select count(*), coalesce(sum(a.preco), 0),
             jsonb_agg(jsonb_build_object('nome', a.nome, 'preco', a.preco) order by a.ordem, a.nome)
        into v_achados, v_extra, v_snap
      from public.adicionais a
      where a.id = any(v_ids) and a.grupo_id = v_item.grupo_adicional_id and a.disponivel;
      if v_achados <> cardinality(v_ids) then raise exception 'Adicional indisponível para: %', v_item.nome; end if;
    end if;

    insert into public.pedido_itens (pedido_id, empresa_id, item_id, nome, preco, quantidade, observacao, ponto_carne, adicionais)
    values (p_pedido, p_empresa, v_item.id, v_item.nome, v_item.preco + v_extra, v_qtd,
            nullif(v_el->>'observacao', ''), v_ponto, v_snap);
    v_sub := v_sub + (v_item.preco + v_extra) * v_qtd;
  end loop;

  select aceite_pendente into v_pendente from public.pedidos where id = p_pedido;
  perform public._estoque_processar_pedido(p_pedido, not coalesce(v_pendente, false));
  return v_sub;
end;
$$;
revoke all on function public._adicionar_itens(uuid, uuid, jsonb) from public, anon, authenticated;

-- Confirmação do cliente mostra os adicionais.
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
