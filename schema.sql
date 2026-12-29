-- =====================================================================
-- CARDÁPIO DIGITAL — schema Supabase (multi-tenant)
-- Rodar inteiro no SQL Editor do Supabase.
-- =====================================================================

create extension if not exists pgcrypto;
create extension if not exists pg_cron;

-- ---------- ENUMS ----------
create type papel_membro  as enum ('dono', 'garcom', 'caixa');
create type tipo_pedido   as enum ('mesa', 'entrega', 'retirada');
create type status_pedido as enum ('novo', 'preparo', 'pronto', 'saiu', 'entregue', 'cancelado');  -- saiu: só entrega
create type status_comanda as enum ('aberta', 'fechada');
create type forma_pagamento as enum ('dinheiro', 'pix', 'cartao_credito', 'cartao_debito');
create type origem_pedido as enum ('web', 'garcom', 'balcao');
create type status_caixa   as enum ('aberto', 'fechado');
create type tipo_movimento as enum ('sangria', 'suprimento');
create type forma_assinatura as enum ('cartao', 'pix');

-- ---------- TABELAS ----------
create table empresas (
  id               uuid primary key default gen_random_uuid(),
  nome             text not null,
  slug             text not null unique             -- seudominio.com/slug
                   constraint empresas_slug_valido check (
                     slug ~ '^[a-z0-9-]{3,40}$'
                     and slug not in ('admin', 'login', 'api', 'balcao', 'garcom', 'pedido', 'painel', '_next', 'icons',
                                      'superadmin', 'termos', 'privacidade', 'redefinir-senha', 'cadastro', 'opengraph-image')
                   ),
  logo_url         text,
  capa_url         text,
  descricao        text,
  horario_texto    text,                            -- ex.: "Ter a Dom, 18h às 23h"
  cor_primaria     text default '#E11D48',
  whatsapp         text,                            -- 55DDDNUMERO
  endereco         text,
  aceita_entrega   boolean not null default true,
  aceita_retirada  boolean not null default true,
  aberto           boolean not null default true,   -- loja aberta p/ pedidos
  formas_pagamento text[] not null default '{dinheiro,pix,cartao_credito,cartao_debito}'
                   constraint empresas_formas_validas check (
                     cardinality(formas_pagamento) >= 1
                     and formas_pagamento <@ array['dinheiro', 'pix', 'cartao_credito', 'cartao_debito']
                   ),
  pix_chave        text constraint empresas_pix_chave_tamanho check (char_length(pix_chave) <= 100), -- checkout e página do pedido
  tempo_entrega_min integer check (tempo_entrega_min >= 0),   -- minutos
  tempo_entrega_max integer check (tempo_entrega_max >= 0),
  tempo_retirada    integer check (tempo_retirada >= 0),
  horarios         jsonb,                           -- {"sab": [{"abre": "18:30", "fecha": "02:00"}], ...} (fecha <= abre: dia seguinte; [] = fechado)
  virada_dia       time not null default '05:00',      -- fim do dia de trabalho (pedido 01:00 conta no dia anterior)
  plano_status     text not null default 'trial'
                   constraint empresas_plano_status check (plano_status in ('trial', 'ativo', 'vencido', 'cancelado')),
  trial_ate        timestamptz default now() + interval '3 days',
  pago_ate         timestamptz,
  forma_assinatura forma_assinatura,  -- forma do último pagamento aprovado; null até pagar
  mp_preapproval_id text unique,
  cortesia         boolean not null default false,
  origem_cadastro  text not null default 'superadmin'
                   constraint empresas_origem_cadastro check (origem_cadastro in ('self', 'superadmin')),
  config_impressao jsonb not null
                   default '{"largura": 80, "vias": 1, "via_cozinha_sem_precos": false, "cabecalho": "", "rodape": ""}',
  ativo            boolean not null default true,   -- assinatura ativa
  ultimo_pedido    integer not null default 0,      -- contador p/ nº do pedido (volta a 1 a cada dia de trabalho)
  ultimo_pedido_dia date,                           -- dia de trabalho do ultimo_pedido (trigger empresas_numero_diario)
  created_at       timestamptz not null default now()
);

create table membros (
  id          uuid primary key default gen_random_uuid(),
  empresa_id  uuid not null references empresas(id) on delete cascade,
  user_id     uuid not null references auth.users(id) on delete cascade,
  nome        text not null,
  papel       papel_membro not null,
  ativo       boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (empresa_id, user_id)
);

create table categorias (
  id          uuid primary key default gen_random_uuid(),
  empresa_id  uuid not null references empresas(id) on delete cascade,
  nome        text not null,
  ordem       integer not null default 0,
  ativo       boolean not null default true
);

create table itens (
  id            uuid primary key default gen_random_uuid(),
  empresa_id    uuid not null references empresas(id) on delete cascade,
  categoria_id  uuid not null references categorias(id) on delete cascade,
  nome          text not null,
  descricao     text,
  preco         numeric(10,2) not null check (preco >= 0),
  foto_url      text,
  disponivel    boolean not null default true,      -- false = esgotado
  destaque      boolean not null default false,     -- máx. 10 por empresa (trigger itens_limite_destaques)
  ordem         integer not null default 0,
  created_at    timestamptz not null default now()
);

create table bairros (
  id             uuid primary key default gen_random_uuid(),
  empresa_id     uuid not null references empresas(id) on delete cascade,
  nome           text not null,
  taxa           numeric(10,2) not null default 0 check (taxa >= 0),
  pedido_minimo  numeric(10,2) not null default 0 check (pedido_minimo >= 0),
  ativo          boolean not null default true,
  unique (empresa_id, nome)
);

create table mesas (
  id          uuid primary key default gen_random_uuid(),
  empresa_id  uuid not null references empresas(id) on delete cascade,
  numero      integer not null,
  ativo       boolean not null default true,
  unique (empresa_id, numero)
);

create table caixas (
  id                  uuid primary key default gen_random_uuid(),
  empresa_id          uuid not null references empresas(id) on delete cascade,
  status              status_caixa not null default 'aberto',
  aberto_por          uuid references membros(id),
  aberto_em           timestamptz not null default now(),
  valor_inicial       numeric(10,2) not null default 0 check (valor_inicial >= 0),
  fechado_por         uuid references membros(id),
  fechado_em          timestamptz,
  valores_informados  jsonb,          -- {"dinheiro": 120.5, "pix": 300, ...} contados no fechamento
  valores_esperados   jsonb,          -- foto do esperado no fechamento (histórico não muda depois)
  observacao          text
);
-- só 1 caixa aberto por empresa
create unique index caixa_aberto_por_empresa on caixas (empresa_id) where status = 'aberto';
create index caixas_empresa_data on caixas (empresa_id, aberto_em desc);

create table caixa_movimentos (
  id          uuid primary key default gen_random_uuid(),
  caixa_id    uuid not null references caixas(id) on delete cascade,
  empresa_id  uuid not null references empresas(id) on delete cascade,
  tipo        tipo_movimento not null,
  valor       numeric(10,2) not null check (valor > 0),
  motivo      text,
  membro_id   uuid references membros(id),
  created_at  timestamptz not null default now()
);
create index caixa_movimentos_caixa on caixa_movimentos (caixa_id);

create table pagamentos (
  id             uuid primary key default gen_random_uuid(),
  empresa_id     uuid not null references empresas(id) on delete cascade,
  provedor       text not null default 'mercadopago' check (provedor = 'mercadopago'),
  tipo           forma_assinatura not null,
  mp_id          text not null unique, -- payment (Pix) ou authorized_payment (cartão)
  status         text not null check (status in ('pendente', 'aprovado', 'recusado', 'cancelado', 'estornado')),
  valor          numeric(10,2) not null check (valor > 0),
  periodo_inicio  timestamptz,
  periodo_fim     timestamptz,
  raw            jsonb not null default '{}'::jsonb,
  created_at     timestamptz not null default now()
);
create index pagamentos_empresa on pagamentos (empresa_id, created_at desc);

-- Idempotência dos e-mails de cobrança (lembretes, boas-vindas, recusado).
create table emails_enviados (
  empresa_id uuid not null references empresas(id) on delete cascade,
  chave      text not null,
  created_at timestamptz not null default now(),
  primary key (empresa_id, chave)
);

create table comandas (
  id          uuid primary key default gen_random_uuid(),
  empresa_id  uuid not null references empresas(id) on delete cascade,
  mesa_id     uuid not null references mesas(id),
  status      status_comanda not null default 'aberta',
  total       numeric(10,2) not null default 0,
  aberta_em   timestamptz not null default now(),
  fechada_em  timestamptz
);
-- só 1 comanda aberta por mesa
create unique index comanda_aberta_por_mesa on comandas (mesa_id) where status = 'aberta';

create table pedidos (
  id                uuid primary key default gen_random_uuid(),
  empresa_id        uuid not null references empresas(id) on delete cascade,
  numero            integer not null,               -- nº sequencial por empresa
  tipo              tipo_pedido not null,
  status            status_pedido not null default 'novo',
  comanda_id        uuid references comandas(id),
  membro_id         uuid references membros(id),    -- garçom que lançou
  cliente_nome      text,
  cliente_telefone  text,
  cancelamento_motivo text,
  endereco          text,
  bairro_id         uuid references bairros(id),
  bairro_nome       text,                           -- snapshot
  taxa_entrega      numeric(10,2) not null default 0,
  subtotal          numeric(10,2) not null default 0,
  total             numeric(10,2) not null default 0,
  observacao        text,
  impresso_em       timestamptz,
  aceite_pendente   boolean not null default false,
  forma_pagamento   forma_pagamento,
  troco_para        numeric(10,2) check (troco_para is null or troco_para >= 0),
  pago              boolean not null default false,
  pago_em           timestamptz,
  aceito_em         timestamptz,
  origem            origem_pedido not null default 'web',
  caixa_id          uuid references caixas(id),       -- caixa em que foi recebido (trigger pedidos_caixa)
  fiado             boolean not null default false,   -- na conta do cliente até receber (Vendas ▸ Fiado)
  created_at        timestamptz not null default now()
);
create index pedidos_empresa_numero on pedidos (empresa_id, numero); -- nº só é único dentro do dia de trabalho
create index pedidos_empresa_status on pedidos (empresa_id, status, created_at desc);
create index pedidos_caixa on pedidos (caixa_id);

-- Nº do pedido volta a 1 a cada dia de trabalho (vira às virada_dia, fuso America/Cuiaba).
-- As RPCs fazem "ultimo_pedido = ultimo_pedido + 1 ... returning": o trigger troca o +1 por 1 quando o dia virou.
create or replace function public.empresas_numero_diario()
returns trigger
language plpgsql
as $$
declare
  v_dia date := ((now() at time zone 'America/Cuiaba') - old.virada_dia)::date;
begin
  if new.ultimo_pedido = old.ultimo_pedido + 1 then
    if old.ultimo_pedido_dia is distinct from v_dia then new.ultimo_pedido := 1; end if;
    new.ultimo_pedido_dia := v_dia;
  end if;
  return new;
end $$;

create trigger empresas_numero_diario before update of ultimo_pedido on empresas
  for each row execute function empresas_numero_diario();
create index pedidos_empresa_data on pedidos (empresa_id, created_at desc);

create table pedido_itens (
  id           uuid primary key default gen_random_uuid(),
  pedido_id    uuid not null references pedidos(id) on delete cascade,
  empresa_id   uuid not null references empresas(id) on delete cascade,
  item_id      uuid references itens(id) on delete set null,
  nome         text not null,                       -- snapshot
  preco        numeric(10,2) not null,              -- snapshot
  quantidade   integer not null check (quantidade > 0),
  observacao   text
);

-- ---------- LIMITE DE DESTAQUES ----------
-- Máx. 10 itens em destaque por empresa. Trava a linha da empresa para duas edições simultâneas
-- não passarem juntas do limite.
create or replace function public._limite_destaques()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if new.destaque and (tg_op = 'INSERT' or not old.destaque or old.empresa_id <> new.empresa_id) then
    perform 1 from empresas where id = new.empresa_id for update;
    if (select count(*) from itens where empresa_id = new.empresa_id and destaque and id <> new.id) >= 10 then
      raise exception 'Máximo de 10 itens em destaque';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public._limite_destaques() from public, anon, authenticated;

create trigger itens_limite_destaques
  before insert or update of destaque, empresa_id on itens
  for each row execute function public._limite_destaques();

-- ---------- HELPER DE PERMISSÃO ----------
create or replace function public.e_membro(p_empresa uuid, p_papeis papel_membro[] default null)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from membros m
    where m.empresa_id = p_empresa
      and m.user_id = auth.uid()
      and m.ativo
      and (p_papeis is null or m.papel = any (p_papeis))
  );
$$;

-- ---------- PLANO / TRIAL ----------
-- Liberada = conta ativa e (cortesia, trial válido, plano ativo ou carência de pagamento em vigor).
create or replace function public.empresa_liberada(p_empresa uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select coalesce((
    select ativo and (
      cortesia
      or plano_status = 'ativo'
      or (plano_status = 'trial' and trial_ate > now())
      or (pago_ate is not null and pago_ate + interval '3 days' > now())
    )
    from empresas where id = p_empresa
  ), false);
$$;
grant execute on function public.empresa_liberada(uuid) to anon, authenticated;

-- Calcula o estado atual e a próxima transição usando horários locais de Cuiabá.
-- Sem horários cadastrados, considera aberto até que o dono configure a agenda.
create or replace function public.status_loja(p_empresa_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare
  v_horarios jsonb;
  v_configurado boolean;
  v_aberto boolean := false;
  v_agora timestamptz := now();
  v_local timestamp;
  v_proxima timestamptz;
  v_fuso constant text := 'America/Cuiaba';
begin
  select e.horarios into v_horarios
  from public.empresas e
  where e.id = p_empresa_id;
  if not found then return null; end if;

  v_configurado := v_horarios is not null
    and jsonb_typeof(v_horarios) = 'object'
    and v_horarios <> '{}'::jsonb;

  if not v_configurado then
    return jsonb_build_object('aberto', true, 'horarios_configurados', false, 'proxima_mudanca', null);
  end if;

  v_local := v_agora at time zone v_fuso;
  with dias as (
    select (v_local::date + serie.dia)::date as dia_local
    from generate_series(-1, 8) as serie(dia)
  ),
  dias_semana as (
    select d.dia_local,
      case extract(dow from d.dia_local)::integer
        when 0 then 'dom' when 1 then 'seg' when 2 then 'ter' when 3 then 'qua'
        when 4 then 'qui' when 5 then 'sex' when 6 then 'sab'
      end as dia_semana
    from dias d
  ),
  turnos as (
    select d.dia_local, t.turno
    from dias_semana d
    cross join lateral jsonb_array_elements(
      case
        when jsonb_typeof(v_horarios -> d.dia_semana) = 'array' then v_horarios -> d.dia_semana
        else '[]'::jsonb
      end
    ) as t(turno)
  ),
  intervalos as (
    select
      (d.dia_local + (d.turno ->> 'abre')::time) at time zone v_fuso as inicio,
      (d.dia_local
        + case when (d.turno ->> 'fecha')::time <= (d.turno ->> 'abre')::time then 1 else 0 end
        + (d.turno ->> 'fecha')::time) at time zone v_fuso as fim
    from turnos d
  )
  select
    coalesce(bool_or(v_agora >= i.inicio and v_agora < i.fim), false),
    case
      when coalesce(bool_or(v_agora >= i.inicio and v_agora < i.fim), false)
        then min(i.fim) filter (where v_agora >= i.inicio and v_agora < i.fim)
      else min(i.inicio) filter (where i.inicio > v_agora)
    end
  into v_aberto, v_proxima
  from intervalos i;

  return jsonb_build_object(
    'aberto', v_aberto,
    'horarios_configurados', true,
    'proxima_mudanca', v_proxima
  );
end;
$$;
revoke all on function public.status_loja(uuid) from public, anon, authenticated;
grant execute on function public.status_loja(uuid) to anon, authenticated, service_role;
comment on column public.empresas.aberto is 'Legado: não controla funcionamento; use empresas.horarios e status_loja.';

-- Pedido novo só em empresa liberada (vale para web, balcão e garçom: todas as RPCs inserem em pedidos).
create or replace function public._pedido_empresa_liberada()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if not empresa_liberada(new.empresa_id) then raise exception 'Loja indisponível no momento'; end if;
  return new;
end;
$$;
revoke all on function public._pedido_empresa_liberada() from public, anon, authenticated;
create trigger pedidos_empresa_liberada before insert on pedidos
  for each row execute function public._pedido_empresa_liberada();

-- ---------- RLS ----------
alter table empresas     enable row level security;
alter table membros      enable row level security;
alter table categorias   enable row level security;
alter table itens        enable row level security;
alter table bairros      enable row level security;
alter table mesas        enable row level security;
alter table comandas     enable row level security;
alter table pedidos      enable row level security;
alter table pedido_itens enable row level security;
alter table caixas           enable row level security;
alter table caixa_movimentos enable row level security;
alter table pagamentos       enable row level security;
-- Leitura para dono/caixa. Escrita só pelas RPCs abaixo (security definer).
create policy "caixa le caixas"     on caixas           for select using (e_membro(empresa_id, '{dono,caixa}'));
create policy "caixa le movimentos" on caixa_movimentos for select using (e_membro(empresa_id, '{dono,caixa}'));
create policy "dono le pagamentos"  on pagamentos       for select using (e_membro(empresa_id, '{dono}'));
alter table emails_enviados  enable row level security; -- sem policy: só service role


-- Leitura pública do cardápio
create policy "publico le empresas"   on empresas   for select using (ativo or e_membro(id));
create policy "publico le categorias" on categorias for select using (ativo or e_membro(empresa_id));
create policy "publico le itens"      on itens      for select using (true);
create policy "publico le bairros"    on bairros    for select using (ativo or e_membro(empresa_id));

-- Dono gerencia cadastro
create policy "dono edita empresa"    on empresas   for update using (e_membro(id, '{dono}'));
create policy "dono gerencia categ"   on categorias for all using (e_membro(empresa_id, '{dono}')) with check (e_membro(empresa_id, '{dono}'));
create policy "dono gerencia itens"   on itens      for all using (e_membro(empresa_id, '{dono}')) with check (e_membro(empresa_id, '{dono}'));
create policy "dono gerencia bairros" on bairros    for all using (e_membro(empresa_id, '{dono}')) with check (e_membro(empresa_id, '{dono}'));
create policy "dono gerencia mesas"   on mesas      for all using (e_membro(empresa_id, '{dono}')) with check (e_membro(empresa_id, '{dono}'));
create policy "dono gerencia membros" on membros    for all using (e_membro(empresa_id, '{dono}')) with check (e_membro(empresa_id, '{dono}'));

-- Equipe (dono, garçom, caixa) lê operação
create policy "equipe le membros"   on membros      for select using (e_membro(empresa_id));
create policy "equipe le mesas"     on mesas        for select using (e_membro(empresa_id));
create policy "equipe le comandas"  on comandas     for select using (e_membro(empresa_id));
create policy "equipe le pedidos"   on pedidos      for select using (e_membro(empresa_id));
create policy "equipe le itens ped" on pedido_itens for select using (e_membro(empresa_id));

-- Caixa/dono atualizam status, impressão e fecham comanda
-- Cancelar só pela RPC cancelar_pedido (security definer), que também desconta da comanda.
create policy "caixa atualiza pedidos"  on pedidos  for update using (e_membro(empresa_id, '{dono,caixa}'))
  with check (e_membro(empresa_id, '{dono,caixa}') and status <> 'cancelado');
create policy "caixa atualiza comandas" on comandas for update using (e_membro(empresa_id, '{dono,caixa}'));

-- Inserção de pedidos SÓ via RPC (preços calculados no servidor).
-- Não existe policy de insert em pedidos/pedido_itens/comandas de propósito.

-- ---------- RPCs DE PEDIDO ----------

-- Interna: adiciona itens ao pedido e devolve subtotal. p_itens = [{item_id, quantidade, observacao}]
create or replace function public._adicionar_itens(p_pedido uuid, p_empresa uuid, p_itens jsonb)
returns numeric
language plpgsql security definer set search_path = public
as $$
declare
  v_el    jsonb;
  v_item  itens%rowtype;
  v_qtd   integer;
  v_sub   numeric(10,2) := 0;
begin
  if p_itens is null or jsonb_array_length(p_itens) = 0 then
    raise exception 'Pedido sem itens';
  end if;

  for v_el in select * from jsonb_array_elements(p_itens) loop
    v_qtd := coalesce((v_el->>'quantidade')::integer, 1);
    if v_qtd <= 0 then raise exception 'Quantidade inválida'; end if;

    select * into v_item from itens
    where id = (v_el->>'item_id')::uuid and empresa_id = p_empresa;

    if not found then raise exception 'Item não encontrado'; end if;
    if not v_item.disponivel then raise exception 'Item esgotado: %', v_item.nome; end if;

    insert into pedido_itens (pedido_id, empresa_id, item_id, nome, preco, quantidade, observacao)
    values (p_pedido, p_empresa, v_item.id, v_item.nome, v_item.preco, v_qtd, nullif(v_el->>'observacao', ''));

    v_sub := v_sub + v_item.preco * v_qtd;
  end loop;

  return v_sub;
end;
$$;
revoke all on function public._adicionar_itens(uuid, uuid, jsonb) from public, anon, authenticated;

-- Interna: valida e cria pedido de entrega/retirada (web ou balcão). Preço sempre do banco.
create or replace function public._criar_pedido_externo(
  p_empresa          uuid,
  p_tipo             tipo_pedido,
  p_itens            jsonb,
  p_cliente_nome     text,
  p_cliente_telefone text,
  p_endereco         text,
  p_bairro_id        uuid,
  p_observacao       text,
  p_forma            forma_pagamento,
  p_troco_para       numeric,
  p_origem           origem_pedido,
  p_exige_cliente    boolean
)
returns json
language plpgsql security definer set search_path = public
as $$
declare
  v_bairro  bairros%rowtype;
  v_numero  integer;
  v_pedido  uuid;
  v_sub     numeric(10,2);
  v_taxa    numeric(10,2) := 0;
begin
  if p_tipo = 'mesa' then raise exception 'Tipo inválido'; end if;
  if p_exige_cliente and (coalesce(trim(p_cliente_nome), '') = '' or coalesce(trim(p_cliente_telefone), '') = '') then
    raise exception 'Informe nome e telefone';
  end if;
  if p_forma is not null and not exists (
    select 1 from empresas where id = p_empresa and p_forma::text = any(formas_pagamento)
  ) then
    raise exception 'Forma de pagamento não aceita por esta loja';
  end if;
  if p_troco_para is not null and p_forma is distinct from 'dinheiro' then
    raise exception 'Troco só vale para pagamento em dinheiro';
  end if;

  if p_tipo = 'entrega' then
    select * into v_bairro from bairros where id = p_bairro_id and empresa_id = p_empresa and ativo;
    if not found then raise exception 'Bairro não atendido'; end if;
    if coalesce(trim(p_endereco), '') = '' then raise exception 'Informe o endereço'; end if;
    v_taxa := v_bairro.taxa;
  end if;

  update empresas set ultimo_pedido = ultimo_pedido + 1 where id = p_empresa returning ultimo_pedido into v_numero;

  insert into pedidos (empresa_id, numero, tipo, cliente_nome, cliente_telefone, endereco, bairro_id, bairro_nome,
                       taxa_entrega, observacao, forma_pagamento, troco_para, origem)
  values (p_empresa, v_numero, p_tipo, nullif(trim(p_cliente_nome), ''), nullif(trim(p_cliente_telefone), ''),
          case when p_tipo = 'entrega' then trim(p_endereco) end, v_bairro.id, v_bairro.nome,
          v_taxa, nullif(trim(p_observacao), ''), p_forma, p_troco_para, p_origem)
  returning id into v_pedido;

  v_sub := _adicionar_itens(v_pedido, p_empresa, p_itens);

  if p_tipo = 'entrega' and v_sub < v_bairro.pedido_minimo then
    raise exception 'Pedido mínimo para este bairro: R$ %', v_bairro.pedido_minimo;
  end if;
  if p_troco_para is not null and p_troco_para < v_sub + v_taxa then
    raise exception 'O troco deve ser para um valor maior ou igual ao total (R$ %)', v_sub + v_taxa;
  end if;

  update pedidos set subtotal = v_sub, total = v_sub + v_taxa where id = v_pedido;

  return json_build_object('id', v_pedido, 'numero', v_numero, 'subtotal', v_sub,
                           'taxa_entrega', v_taxa, 'total', v_sub + v_taxa);
end;
$$;
revoke all on function public._criar_pedido_externo(uuid, tipo_pedido, jsonb, text, text, text, uuid, text, forma_pagamento, numeric, origem_pedido, boolean)
  from public, anon, authenticated;

-- Pedido do cardápio público: agora exige forma de pagamento (troco opcional, só dinheiro).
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
  p_troco_para       numeric default null
)
returns json
language plpgsql security definer set search_path = public
as $$
declare
  v_emp empresas%rowtype;
  v_pedido json;
begin
  select * into v_emp from empresas where slug = p_slug and ativo;
  if not found then raise exception 'Empresa não encontrada'; end if;
  if p_forma_pagamento is null then raise exception 'Informe a forma de pagamento'; end if;
  if p_tipo = 'entrega' and not v_emp.aceita_entrega then raise exception 'Empresa não faz entrega'; end if;
  if p_tipo = 'retirada' and not v_emp.aceita_retirada then raise exception 'Empresa não aceita retirada'; end if;

  return _criar_pedido_externo(v_emp.id, p_tipo, p_itens, p_cliente_nome, p_cliente_telefone, p_endereco,
                               p_bairro_id, p_observacao, p_forma_pagamento, p_troco_para, 'web', true);
end;
$$;
grant execute on function public.criar_pedido_publico(text, tipo_pedido, jsonb, text, text, forma_pagamento, text, uuid, text, numeric)
  to anon, authenticated;

-- Pedido lançado no painel (dono/caixa): retirada (cliente opcional) ou entrega (cliente obrigatório).
-- Não checa loja aberta nem aceita_entrega/retirada: é a equipe lançando (ex.: pedido por telefone).
create or replace function public.criar_pedido_balcao(
  p_empresa_id       uuid,
  p_tipo             tipo_pedido,
  p_itens            jsonb,
  p_cliente_nome     text default null,
  p_cliente_telefone text default null,
  p_endereco         text default null,
  p_bairro_id        uuid default null,
  p_observacao       text default null,
  p_forma_pagamento  forma_pagamento default null,
  p_troco_para       numeric default null
)
returns json
language plpgsql security definer set search_path = public
as $$
begin
  if not e_membro(p_empresa_id, '{dono,caixa}') then raise exception 'Sem permissão'; end if;
  return _criar_pedido_externo(p_empresa_id, p_tipo, p_itens, p_cliente_nome, p_cliente_telefone, p_endereco,
                               p_bairro_id, p_observacao, p_forma_pagamento, p_troco_para, 'balcao',
                               p_tipo = 'entrega');
end;
$$;
grant execute on function public.criar_pedido_balcao(uuid, tipo_pedido, jsonb, text, text, text, uuid, text, forma_pagamento, numeric)
  to authenticated;

-- Pedido do garçom (mesa). Abre comanda se não houver.
create or replace function public.criar_pedido_mesa(
  p_mesa_id     uuid,
  p_itens       jsonb,
  p_observacao  text default null,
  p_imprimir    boolean default true
)
returns json
language plpgsql security definer set search_path = public
as $$
declare
  v_mesa     mesas%rowtype;
  v_membro   uuid;
  v_comanda  uuid;
  v_numero   integer;
  v_pedido   uuid;
  v_sub      numeric(10,2);
begin
  select * into v_mesa from mesas where id = p_mesa_id and ativo;
  if not found then raise exception 'Mesa não encontrada'; end if;

  select id into v_membro from membros
  where empresa_id = v_mesa.empresa_id and user_id = auth.uid() and ativo;
  if v_membro is null then raise exception 'Sem permissão'; end if;

  select id into v_comanda from comandas where mesa_id = v_mesa.id and status = 'aberta';
  if v_comanda is null then
    insert into comandas (empresa_id, mesa_id) values (v_mesa.empresa_id, v_mesa.id)
    returning id into v_comanda;
  end if;

  update empresas set ultimo_pedido = ultimo_pedido + 1 where id = v_mesa.empresa_id
  returning ultimo_pedido into v_numero;

  -- impresso_em preenchido = o painel não imprime (garçom escolheu só lançar na comanda).
  insert into pedidos (empresa_id, numero, tipo, comanda_id, membro_id, observacao, origem, impresso_em)
  values (v_mesa.empresa_id, v_numero, 'mesa', v_comanda, v_membro, nullif(p_observacao, ''), 'garcom',
          case when p_imprimir then null else now() end)
  returning id into v_pedido;

  v_sub := _adicionar_itens(v_pedido, v_mesa.empresa_id, p_itens);

  update pedidos  set subtotal = v_sub, total = v_sub where id = v_pedido;
  update comandas set total = total + v_sub where id = v_comanda;

  return json_build_object('id', v_pedido, 'numero', v_numero, 'comanda_id', v_comanda, 'total', v_sub);
end;
$$;
grant execute on function public.criar_pedido_mesa(uuid, jsonb, text, boolean) to authenticated;

-- Fecha a comanda e marca como pagos os pedidos dela (não cancelados), numa transação só.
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

-- Tela de login do garçom (/[slug]/garcom): lista só id e nome, sem e-mail.
create or replace function public.listar_garcons(p_slug text)
returns table (id uuid, nome text)
language sql stable security definer set search_path = public
as $$
  select m.id, m.nome
  from membros m join empresas e on e.id = m.empresa_id
  where e.slug = p_slug and empresa_liberada(e.id) and m.ativo and m.papel = 'garcom'
  order by m.nome;
$$;
grant execute on function public.listar_garcons(text) to anon, authenticated;

-- Acompanhamento do pedido pelo cliente (/[slug]/pedido/[id]). Sem telefone/endereço; só pedidos não-mesa
-- e só se o pedido for da empresa do slug (evita exibir o pedido com a marca de outra loja).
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
    'itens', coalesce((
      select json_agg(json_build_object('nome', i.nome, 'preco', i.preco,
                                        'quantidade', i.quantidade, 'observacao', i.observacao))
      from pedido_itens i where i.pedido_id = p.id
    ), '[]'::json)
  )
  from pedidos p join empresas e on e.id = p.empresa_id
  where p.id = p_id and e.slug = p_slug and p.tipo <> 'mesa';
$$;
grant execute on function public.ver_pedido_publico(text, uuid) to anon, authenticated;

-- Cancela pedido (dono/caixa) e tira o valor da comanda aberta, se for de mesa.
create or replace function public.cancelar_pedido(p_id uuid)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_ped pedidos%rowtype;
begin
  select * into v_ped from pedidos where id = p_id for update;
  if not found then raise exception 'Pedido não encontrado'; end if;
  if not e_membro(v_ped.empresa_id, '{dono,caixa}') then raise exception 'Sem permissão'; end if;
  if v_ped.status = 'cancelado' then return; end if;

  if v_ped.comanda_id is not null then
    update comandas set total = greatest(total - v_ped.total, 0)
    where id = v_ped.comanda_id and status = 'aberta';
    if not found then raise exception 'Comanda já fechada'; end if;
  end if;

  update pedidos set status = 'cancelado' where id = p_id;
end;
$$;
grant execute on function public.cancelar_pedido(uuid) to authenticated;

-- Só o painel (ou o agendador) pode aceitar/recusar pedidos públicos pendentes.
create or replace function public.aceitar_pedido(p_id uuid)
returns boolean
language plpgsql security definer set search_path = public
as $$
declare
  v_ped pedidos%rowtype;
begin
  select * into v_ped from pedidos where id = p_id for update;
  if not found then raise exception 'Pedido não encontrado'; end if;
  if not e_membro(v_ped.empresa_id, '{dono,caixa}') then raise exception 'Sem permissão'; end if;
  if v_ped.origem <> 'web' or v_ped.tipo not in ('entrega', 'retirada') then
    raise exception 'Somente pedidos web de entrega ou retirada podem ser aceitos por esta ação';
  end if;
  if not v_ped.aceite_pendente then return false; end if;

  update pedidos set status = 'preparo', aceite_pendente = false, aceito_em = now() where id = p_id;
  return true;
end;
$$;
grant execute on function public.aceitar_pedido(uuid) to authenticated;

create or replace function public.recusar_pedido(p_id uuid, p_motivo text default null)
returns boolean
language plpgsql security definer set search_path = public
as $$
declare
  v_ped pedidos%rowtype;
begin
  select * into v_ped from pedidos where id = p_id for update;
  if not found then raise exception 'Pedido não encontrado'; end if;
  if not e_membro(v_ped.empresa_id, '{dono,caixa}') then raise exception 'Sem permissão'; end if;
  if v_ped.origem <> 'web' or v_ped.tipo not in ('entrega', 'retirada') then
    raise exception 'Somente pedidos web de entrega ou retirada podem ser recusados por esta ação';
  end if;
  if not v_ped.aceite_pendente then return false; end if;

  if v_ped.cupom_id is not null then
    update cupons set usos = greatest(usos - 1, 0) where id = v_ped.cupom_id;
    update recuperador_envios set convertido_pedido_id = null where convertido_pedido_id = p_id;
  end if;

  update pedidos
  set status = 'cancelado', aceite_pendente = false, cancelamento_motivo = nullif(trim(p_motivo), '')
  where id = p_id;
  return true;
end;
$$;
grant execute on function public.recusar_pedido(uuid, text) to authenticated;

create or replace function public.aceitar_pedidos_expirados()
returns integer
language plpgsql security definer set search_path = public
as $$
declare
  v_quantidade integer;
begin
  update pedidos
  set status = 'preparo', aceite_pendente = false, aceito_em = now()
  where aceite_pendente
    and origem = 'web'
    and tipo in ('entrega', 'retirada')
    and created_at <= now() - interval '5 minutes';
  get diagnostics v_quantidade = row_count;
  return v_quantidade;
end;
$$;
revoke all on function public.aceitar_pedidos_expirados() from public, anon, authenticated;

select cron.schedule(
  'aceitar-pedidos-expirados',
  '* * * * *',
  'select public.aceitar_pedidos_expirados();'
);

-- ---------- CAIXA, RELATÓRIO, LOJA, REORDENAR (007) ----------
-- Ao marcar pago, exige caixa aberto, liga o pedido a ele e grava pago_em com a hora do servidor.
-- Ao desmarcar, solta. Já pago: caixa_id/pago_em não mudam (nem por update direto do client).
create or replace function public._pedido_caixa()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if new.pago then
    if tg_op = 'UPDATE' and old.pago then
      new.caixa_id := old.caixa_id;
      new.pago_em  := old.pago_em;
    else
      new.pago_em := now();
      select id into new.caixa_id from caixas where empresa_id = new.empresa_id and status = 'aberto';
      if new.caixa_id is null then raise exception 'Nenhum caixa aberto: abra o caixa para receber'; end if;
    end if;
  else
    if tg_op = 'UPDATE' and old.pago and old.caixa_id is not null
       and exists (select 1 from caixas where id = old.caixa_id and status = 'fechado') then
      raise exception 'Este pagamento já está num caixa fechado';
    end if;
    new.caixa_id := null;
    new.pago_em  := null;
  end if;
  return new;
end;
$$;
revoke all on function public._pedido_caixa() from public, anon, authenticated;
create trigger pedidos_caixa before insert or update on pedidos
  for each row execute function public._pedido_caixa();

-- ---------- HELPERS ----------
-- Membro (dono/caixa) logado na empresa, ou erro.
create or replace function public._membro_caixa(p_empresa uuid)
returns uuid
language plpgsql stable security definer set search_path = public
as $$
declare
  v_membro uuid;
begin
  select id into v_membro from membros
  where empresa_id = p_empresa and user_id = auth.uid() and ativo and papel in ('dono', 'caixa');
  if v_membro is null then raise exception 'Sem permissão'; end if;
  return v_membro;
end;
$$;
revoke all on function public._membro_caixa(uuid) from public, anon, authenticated;

-- Resumo de um caixa: entradas por forma (pedidos pagos, não cancelados), sangrias, suprimentos e esperado.
-- Dinheiro esperado = valor inicial + vendas em dinheiro + suprimentos − sangrias.
create or replace function public._resumo_caixa(p_caixa uuid)
returns json
language sql stable security definer set search_path = public
as $$
  with c as (select * from caixas where id = p_caixa),
  entradas as (
    select p.forma_pagamento::text as forma, sum(p.total) as valor, count(*) as pedidos
    from pedidos p where p.caixa_id = p_caixa and p.pago and p.status <> 'cancelado'
    group by 1
  ),
  mov as (
    select coalesce(sum(valor) filter (where tipo = 'sangria'), 0)    as sangrias,
           coalesce(sum(valor) filter (where tipo = 'suprimento'), 0) as suprimentos
    from caixa_movimentos where caixa_id = p_caixa
  )
  select json_build_object(
    'caixa', (select row_to_json(c) from c),
    'aberto_por_nome',  (select m.nome from membros m join c on m.id = c.aberto_por),
    'fechado_por_nome', (select m.nome from membros m join c on m.id = c.fechado_por),
    'entradas', coalesce((select json_object_agg(coalesce(forma, 'a_definir'), valor) from entradas), '{}'::json),
    'qtd_pedidos', coalesce((select sum(pedidos) from entradas), 0),
    'total_vendas', coalesce((select sum(valor) from entradas), 0),
    'sangrias', (select sangrias from mov),
    'suprimentos', (select suprimentos from mov),
    'esperado', coalesce((select valores_esperados::json from c), json_build_object(
      'dinheiro', (select valor_inicial from c) + coalesce((select valor from entradas where forma = 'dinheiro'), 0)
                  + (select suprimentos from mov) - (select sangrias from mov),
      'pix', coalesce((select valor from entradas where forma = 'pix'), 0),
      'cartao_credito', coalesce((select valor from entradas where forma = 'cartao_credito'), 0),
      'cartao_debito', coalesce((select valor from entradas where forma = 'cartao_debito'), 0)
    )),
    'movimentos', coalesce((
      select json_agg(json_build_object('id', mv.id, 'tipo', mv.tipo, 'valor', mv.valor, 'motivo', mv.motivo,
                                        'created_at', mv.created_at, 'membro', m.nome) order by mv.created_at)
      from caixa_movimentos mv left join membros m on m.id = mv.membro_id
      where mv.caixa_id = p_caixa
    ), '[]'::json)
  );
$$;
revoke all on function public._resumo_caixa(uuid) from public, anon, authenticated;

-- ---------- RPCs DE CAIXA (dono/caixa) ----------
create or replace function public.abrir_caixa(p_empresa_id uuid, p_valor_inicial numeric default 0)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_membro uuid := _membro_caixa(p_empresa_id);
  v_caixa  uuid;
begin
  if coalesce(p_valor_inicial, 0) < 0 then raise exception 'Valor inicial inválido'; end if;
  insert into caixas (empresa_id, aberto_por, valor_inicial)
  values (p_empresa_id, v_membro, coalesce(p_valor_inicial, 0))
  returning id into v_caixa;
  return v_caixa;
exception when unique_violation then
  raise exception 'Já existe um caixa aberto';
end;
$$;
grant execute on function public.abrir_caixa(uuid, numeric) to authenticated;

create or replace function public.registrar_movimento(p_empresa_id uuid, p_tipo tipo_movimento, p_valor numeric, p_motivo text default null)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_membro uuid := _membro_caixa(p_empresa_id);
  v_caixa  uuid;
  v_id     uuid;
begin
  if coalesce(p_valor, 0) <= 0 then raise exception 'Informe um valor maior que zero'; end if;
  select id into v_caixa from caixas where empresa_id = p_empresa_id and status = 'aberto';
  if v_caixa is null then raise exception 'Nenhum caixa aberto'; end if;
  insert into caixa_movimentos (caixa_id, empresa_id, tipo, valor, motivo, membro_id)
  values (v_caixa, p_empresa_id, p_tipo, p_valor, nullif(trim(p_motivo), ''), v_membro)
  returning id into v_id;
  return v_id;
end;
$$;
grant execute on function public.registrar_movimento(uuid, tipo_movimento, numeric, text) to authenticated;

-- Fecha o caixa aberto. Devolve esperado × informado × diferença por forma de pagamento.
create or replace function public.fechar_caixa(p_empresa_id uuid, p_valores_informados jsonb, p_observacao text default null)
returns json
language plpgsql security definer set search_path = public
as $$
declare
  v_membro   uuid := _membro_caixa(p_empresa_id);
  v_caixa    uuid;
  v_resumo   json;
  v_esperado jsonb;
  v_dif      jsonb := '{}';
  v_forma    text;
begin
  select id into v_caixa from caixas where empresa_id = p_empresa_id and status = 'aberto' for update;
  if v_caixa is null then raise exception 'Nenhum caixa aberto'; end if;
  if p_valores_informados is null or jsonb_typeof(p_valores_informados) <> 'object' then
    raise exception 'Informe os valores contados';
  end if;

  v_resumo   := _resumo_caixa(v_caixa);
  v_esperado := (v_resumo -> 'esperado')::jsonb;
  for v_forma in select jsonb_object_keys(v_esperado) loop
    v_dif := v_dif || jsonb_build_object(v_forma,
      coalesce((p_valores_informados ->> v_forma)::numeric, 0) - (v_esperado ->> v_forma)::numeric);
  end loop;

  update caixas set status = 'fechado', fechado_por = v_membro, fechado_em = now(),
                    valores_informados = p_valores_informados, valores_esperados = v_esperado,
                    observacao = nullif(trim(p_observacao), '')
  where id = v_caixa;

  return json_build_object('caixa_id', v_caixa, 'esperado', v_esperado,
                           'informado', p_valores_informados, 'diferenca', v_dif,
                           'resumo', _resumo_caixa(v_caixa));
end;
$$;
grant execute on function public.fechar_caixa(uuid, jsonb, text) to authenticated;

create or replace function public.resumo_caixa(p_caixa_id uuid)
returns json
language plpgsql stable security definer set search_path = public
as $$
declare
  v_emp uuid;
begin
  select empresa_id into v_emp from caixas where id = p_caixa_id;
  if v_emp is null then raise exception 'Caixa não encontrado'; end if;
  perform _membro_caixa(v_emp);
  return _resumo_caixa(p_caixa_id);
end;
$$;
grant execute on function public.resumo_caixa(uuid) to authenticated;

-- ---------- REORDENAR (drag-and-drop) numa transação só ----------
create or replace function public.reordenar(p_tabela text, p_ids uuid[])
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if p_tabela = 'categorias' then
    if exists (select 1 from categorias where id = any(p_ids) and not e_membro(empresa_id, '{dono}')) then
      raise exception 'Sem permissão';
    end if;
    update categorias c set ordem = o.n - 1
    from unnest(p_ids) with ordinality as o(id, n) where c.id = o.id;
  elsif p_tabela = 'itens' then
    if exists (select 1 from itens where id = any(p_ids) and not e_membro(empresa_id, '{dono}')) then
      raise exception 'Sem permissão';
    end if;
    update itens i set ordem = o.n - 1
    from unnest(p_ids) with ordinality as o(id, n) where i.id = o.id;
  else
    raise exception 'Tabela inválida';
  end if;
end;
$$;
grant execute on function public.reordenar(text, uuid[]) to authenticated;

-- ---------- RELATÓRIO DE VENDAS (dono/caixa) ----------
-- Período [p_inicio, p_fim) nos limites do dia de trabalho (empresas.virada_dia). Faturamento = pedidos não cancelados.
-- Horas no fuso informado; por_dia agrupa por dia de trabalho (desloca pela virada).
create or replace function public.relatorio_vendas(p_empresa_id uuid, p_inicio timestamptz, p_fim timestamptz,
                                                   p_tz text default 'America/Cuiaba', p_virada time default '00:00')
returns json
language plpgsql stable security definer set search_path = public
as $$
begin
  perform _membro_caixa(p_empresa_id);
  return (
    with base as (
      select * from pedidos
      where empresa_id = p_empresa_id and created_at >= p_inicio and created_at < p_fim
    ),
    validos as (select * from base where status <> 'cancelado' and not aceite_pendente)
    select json_build_object(
      'faturamento', coalesce((select sum(total) from validos), 0),
      'pedidos', (select count(*) from validos),
      'ticket_medio', coalesce((select round(avg(total), 2) from validos), 0),
      'cancelados', (select count(*) from base where status = 'cancelado'),
      'valor_cancelado', coalesce((select sum(total) from base where status = 'cancelado'), 0),
      'por_forma', coalesce((
        select json_agg(json_build_object('forma', f, 'valor', v, 'pedidos', n) order by v desc)
        from (select coalesce(forma_pagamento::text, 'a_definir') f, sum(total) v, count(*) n from validos group by 1) x
      ), '[]'::json),
      'por_tipo', coalesce((
        select json_agg(json_build_object('tipo', t, 'valor', v, 'pedidos', n) order by v desc)
        from (select tipo::text t, sum(total) v, count(*) n from validos group by 1) x
      ), '[]'::json),
      'por_origem', coalesce((
        select json_agg(json_build_object('origem', o, 'valor', v, 'pedidos', n) order by v desc)
        from (select origem::text o, sum(total) v, count(*) n from validos group by 1) x
      ), '[]'::json),
      'top_produtos', coalesce((
        select json_agg(json_build_object('nome', nome, 'quantidade', q, 'valor', v) order by q desc, v desc)
        from (
          select i.nome, sum(i.quantidade) q, sum(i.preco * i.quantidade) v
          from pedido_itens i join validos p on p.id = i.pedido_id
          group by coalesce(i.item_id::text, i.nome), i.nome
          order by q desc, v desc limit 10
        ) x
      ), '[]'::json),
      'por_hora', coalesce((
        select json_agg(json_build_object('hora', h, 'valor', v, 'pedidos', n) order by h)
        from (select extract(hour from created_at at time zone p_tz)::int h, sum(total) v, count(*) n from validos group by 1) x
      ), '[]'::json),
      'por_dia', coalesce((
        select json_agg(json_build_object('dia', d, 'valor', v, 'pedidos', n) order by d)
        from (select ((created_at at time zone p_tz) - p_virada::interval)::date d, sum(total) v, count(*) n from validos group by 1) x
      ), '[]'::json)
    )
  );
end;
$$;
grant execute on function public.relatorio_vendas(uuid, timestamptz, timestamptz, text, time) to authenticated;

-- ---------- WHATSAPP ----------
-- Uma instância Evolution por empresa ("cardapio-{empresa_id}"). Escrita só pelo server (service role).
create table whatsapp_conexoes (
  empresa_id    uuid primary key references empresas(id) on delete cascade,
  instancia     text not null unique,
  status        text not null default 'desconectado'
                check (status in ('desconectado', 'aguardando_qr', 'conectado')),
  numero        text,
  conectado_em  timestamptz
);

create table bot_mensagens (
  empresa_id  uuid not null references empresas(id) on delete cascade,
  tipo        text not null check (tipo in ('boas_vindas', 'fazer_pedido', 'ausencia', 'horarios', 'promocoes', 'informacoes',
                                            'pedido_recebido', 'pedido_preparo', 'pedido_saiu', 'pedido_pronto_retirada', 'pedido_pronto_entrega',
                                            'pedido_entregue', 'pedido_cancelado')),
  texto       text not null,
  ativo       boolean not null default true,
  primary key (empresa_id, tipo)
);

create table bot_config (
  empresa_id                uuid primary key references empresas(id) on delete cascade,
  ia_ativa                  boolean not null default false,
  pausa_humano_minutos      integer not null default 30 check (pausa_humano_minutos between 0 and 1440),
  intervalo_saudacao_horas  integer not null default 3 check (intervalo_saudacao_horas between 0 and 720)
);

-- Estado por contato: saudação e pausa quando um atendente responde pelo celular.
create table bot_conversas (
  id               uuid primary key default gen_random_uuid(),
  empresa_id       uuid not null references empresas(id) on delete cascade,
  telefone         text not null,
  ultimo_contato   timestamptz not null default now(),
  ultima_saudacao  timestamptz,
  pausado_ate      timestamptz,
  unique (empresa_id, telefone)
);

-- Idempotência: ids de mensagens já tratadas/enviadas e avisos de pedido já mandados.
-- shortcut: cresce sem limite; apagar linhas com mais de 7 dias (pg_cron) quando o volume pesar.
create table whatsapp_eventos (
  id          text primary key,
  created_at  timestamptz not null default now()
);

alter table whatsapp_conexoes enable row level security;
alter table bot_mensagens     enable row level security;
alter table bot_config        enable row level security;
alter table bot_conversas     enable row level security;   -- sem policy: só service role
alter table whatsapp_eventos  enable row level security;   -- sem policy: só service role

create policy "dono le conexao"      on whatsapp_conexoes for select using (e_membro(empresa_id, '{dono}'));
create policy "dono le mensagens"    on bot_mensagens     for select using (e_membro(empresa_id, '{dono}'));
create policy "dono edita mensagens" on bot_mensagens     for update using (e_membro(empresa_id, '{dono}'))
  with check (e_membro(empresa_id, '{dono}'));
create policy "dono le config bot"    on bot_config for select using (e_membro(empresa_id, '{dono}'));
create policy "dono edita config bot" on bot_config for update using (e_membro(empresa_id, '{dono}'))
  with check (e_membro(empresa_id, '{dono}'));

-- ---------- CADASTRO: limite por IP ----------
create table cadastro_tentativas (
  id          bigint generated always as identity primary key,
  ip          text not null,
  created_at  timestamptz not null default now()
);
create index cadastro_tentativas_ip on cadastro_tentativas (ip, created_at desc);
alter table cadastro_tentativas enable row level security;   -- sem policy: só service role

-- ---------- SUPER ADMIN: empresas, pedidos dos últimos 30 dias e plano ----------
-- Só service role (o Route Handler /api/superadmin valida o e-mail em SUPERADMIN_EMAILS antes de chamar).
create or replace function public.superadmin_empresas()
returns table (id uuid, nome text, slug text, ativo boolean, created_at timestamptz, pedidos_30d bigint, dono_email text,
               plano_status text, trial_ate timestamptz, pago_ate timestamptz, forma_assinatura forma_assinatura,
               cortesia boolean, origem_cadastro text)
language sql stable security definer set search_path = public
as $$
  select e.id, e.nome, e.slug, e.ativo, e.created_at,
         (select count(*) from pedidos p where p.empresa_id = e.id and p.created_at >= now() - interval '30 days'),
         (select u.email::text from membros m join auth.users u on u.id = m.user_id
          where m.empresa_id = e.id and m.papel = 'dono' order by m.created_at limit 1),
         e.plano_status, e.trial_ate, e.pago_ate, e.forma_assinatura, e.cortesia, e.origem_cadastro
  from empresas e
  order by e.created_at desc;
$$;
revoke all on function public.superadmin_empresas() from public, anon, authenticated;
grant execute on function public.superadmin_empresas() to service_role;

-- ---------- ASSINATURA (Mercado Pago) ----------
-- Grava/atualiza um pagamento do MP. Aprovado (1ª vez): estende pago_ate (Pix: +30 dias; cartão: +1 mês) a partir do
-- maior entre pago_ate e agora. Estornado depois de aprovado: tira o mesmo período. Aprovado só muda para estornado,
-- estornado é final. Idempotente por mp_id.
create or replace function public.registrar_pagamento_mp(
  p_empresa uuid, p_tipo forma_assinatura, p_mp_id text, p_status text, p_valor numeric, p_raw jsonb
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_antes    text;
  v_periodo  interval;
  v_inicio   timestamptz;
  v_fim      timestamptz;
  v_primeiro boolean := false;
begin
  -- Trava a empresa: dois webhooks simultâneos do mesmo pagamento não estendem duas vezes.
  select greatest(coalesce(pago_ate, now()), now()) into v_inicio from empresas where id = p_empresa for update;
  if not found then raise exception 'Empresa não encontrada'; end if;
  select status, periodo_fim - periodo_inicio into v_antes, v_periodo from pagamentos where mp_id = p_mp_id;
  if v_antes = p_status or v_antes = 'estornado' or (v_antes = 'aprovado' and p_status <> 'estornado') then
    return jsonb_build_object('mudou', false, 'primeiro', false);
  end if;

  if p_status = 'aprovado' then
    v_primeiro := not exists (select 1 from pagamentos where empresa_id = p_empresa and status = 'aprovado');
    v_fim := v_inicio + case p_tipo when 'pix' then interval '30 days' else interval '1 month' end;
    update empresas set pago_ate = v_fim, plano_status = 'ativo', forma_assinatura = p_tipo where id = p_empresa;
  else
    v_inicio := null;
    if p_status = 'estornado' and v_antes = 'aprovado' and v_periodo is not null then
      -- Já passou da carência com os dias a menos: vence na hora (sem esperar a rotina).
      update empresas set pago_ate = pago_ate - v_periodo,
        plano_status = case when plano_status = 'ativo' and not cortesia and pago_ate - v_periodo + interval '3 days' <= now()
                            then 'vencido' else plano_status end
      where id = p_empresa;
    end if;
  end if;

  insert into pagamentos (empresa_id, tipo, mp_id, status, valor, periodo_inicio, periodo_fim, raw)
  values (p_empresa, p_tipo, p_mp_id, p_status, p_valor, v_inicio, v_fim, p_raw)
  on conflict (mp_id) do update set status = excluded.status, valor = excluded.valor, raw = excluded.raw,
    -- Estorno mantém o período original no histórico.
    periodo_inicio = coalesce(excluded.periodo_inicio, pagamentos.periodo_inicio),
    periodo_fim = coalesce(excluded.periodo_fim, pagamentos.periodo_fim);
  return jsonb_build_object('mudou', true, 'primeiro', v_primeiro);
end;
$$;
revoke all on function public.registrar_pagamento_mp(uuid, forma_assinatura, text, text, numeric, jsonb) from public, anon, authenticated;
grant execute on function public.registrar_pagamento_mp(uuid, forma_assinatura, text, text, numeric, jsonb) to service_role;

-- ---------- REALTIME (painel do balcão) ----------
alter publication supabase_realtime add table pedidos;

-- ---------- STORAGE (fotos e logos) ----------
-- Caminho dos arquivos: {empresa_id}/arquivo.jpg
insert into storage.buckets (id, name, public) values ('fotos', 'fotos', true)
on conflict (id) do nothing;

create policy "dono envia fotos" on storage.objects for insert to authenticated
  with check (bucket_id = 'fotos' and public.e_membro(((storage.foldername(name))[1])::uuid, '{dono}'));
create policy "dono altera fotos" on storage.objects for update to authenticated
  using (bucket_id = 'fotos' and public.e_membro(((storage.foldername(name))[1])::uuid, '{dono}'));
create policy "dono apaga fotos" on storage.objects for delete to authenticated
  using (bucket_id = 'fotos' and public.e_membro(((storage.foldername(name))[1])::uuid, '{dono}'));

-- =====================================================================
-- SEED DE TESTE (rodar depois de criar seu usuário em Authentication > Users)
-- Troque o e-mail abaixo pelo seu.
-- =====================================================================
-- with e as (
--   insert into empresas (nome, slug, whatsapp) values ('Lanchonete Teste', 'teste', '5566999999999')
--   returning id
-- )
-- insert into membros (empresa_id, user_id, nome, papel)
-- select e.id, u.id, 'Rick', 'dono' from e, auth.users u where u.email = 'SEU@EMAIL.COM';


-- 012: clientes (com backfill), cupons de desconto e recuperador de clientes inativos.
-- Rodar no SQL Editor do Supabase em bancos criados antes desta mudança (depois da 011).

-- ---------- TELEFONE NORMALIZADO ----------
-- Só dígitos com 55; celular sempre com o 9 depois do DDD (migration 032). Menos de 10 dígitos = null.
create or replace function public.normalizar_telefone(p text)
returns text
language sql immutable set search_path = public
as $$
  select regexp_replace(case when length(d) between 10 and 11 then '55' || d when length(d) >= 12 then d end,
                        '^(55\d{2})([6-9]\d{7})$', '\19\2')
  from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) x;
$$;

-- ---------- CLIENTES ----------
create table clientes (
  id                     uuid primary key default gen_random_uuid(),
  empresa_id             uuid not null references empresas(id) on delete cascade,
  telefone               text not null,
  nome                   text,
  endereco               text,
  bairro_id              uuid references bairros(id) on delete set null,
  primeiro_pedido        timestamptz,
  ultimo_pedido          timestamptz,
  total_pedidos          integer not null default 0,          -- só pedidos não cancelados
  total_gasto            numeric(10,2) not null default 0,
  optout_ofertas         boolean not null default false,      -- respondeu SAIR/PARAR
  ultimo_recuperador_em  timestamptz,
  created_at             timestamptz not null default now(),
  unique (empresa_id, telefone)
);
create index clientes_empresa_ultimo on clientes (empresa_id, ultimo_pedido);

alter table clientes enable row level security;
create policy "caixa le clientes" on clientes for select using (e_membro(empresa_id, '{dono,caixa}'));

-- ---------- CUPONS ----------
create table cupons (
  id             uuid primary key default gen_random_uuid(),
  empresa_id     uuid not null references empresas(id) on delete cascade,
  codigo         text not null check (codigo ~ '^[A-Z0-9_-]{3,30}$'),   -- sempre maiúsculo
  tipo           text not null check (tipo in ('percentual', 'valor', 'frete_gratis')),
  valor          numeric(10,2) not null default 0 check (valor >= 0),
  pedido_minimo  numeric(10,2) not null default 0 check (pedido_minimo >= 0),
  validade       timestamptz,                                          -- null = sem validade
  usos_max       integer check (usos_max is null or usos_max > 0),     -- null = ilimitado
  usos           integer not null default 0,
  cliente_id     uuid references clientes(id) on delete cascade,       -- cupom exclusivo
  origem         text not null default 'manual' check (origem in ('manual', 'recuperador')),
  ativo          boolean not null default true,
  mostrar_no_cardapio boolean not null default false,
  created_at     timestamptz not null default now(),
  unique (empresa_id, codigo),
  check (tipo <> 'percentual' or valor <= 100)
);

alter table cupons enable row level security;
create policy "caixa le cupons"   on cupons for select using (e_membro(empresa_id, '{dono,caixa}'));
create policy "dono gerencia cupons" on cupons for all using (e_membro(empresa_id, '{dono}'))
  with check (e_membro(empresa_id, '{dono}') and origem = 'manual');

-- Lista pública com os campos promocionais necessários; clientes exclusivos ficam sempre ocultos.
create or replace function public.cupons_publicos_cardapio(p_slug text)
returns table (codigo text, tipo text, valor numeric, pedido_minimo numeric)
language sql stable security definer set search_path = public
as $$
  select c.codigo, c.tipo, c.valor, c.pedido_minimo
  from cupons c
  join empresas e on e.id = c.empresa_id
  where e.slug = p_slug
    and e.ativo
    and empresa_liberada(e.id)
    and c.mostrar_no_cardapio
    and c.ativo
    and (c.validade is null or c.validade > now())
    and (c.usos_max is null or c.usos < c.usos_max)
    and c.cliente_id is null
    and (c.tipo <> 'frete_gratis' or e.aceita_entrega)
  order by c.codigo;
$$;
revoke all on function public.cupons_publicos_cardapio(text) from public, anon, authenticated;
grant execute on function public.cupons_publicos_cardapio(text) to anon, authenticated;

alter table pedidos
  add column cliente_id uuid references clientes(id) on delete set null,
  add column cupom_id   uuid references cupons(id) on delete set null,
  add column desconto   numeric(10,2) not null default 0 check (desconto >= 0);
create index pedidos_cliente on pedidos (cliente_id, created_at desc);
create index pedidos_cupom on pedidos (cupom_id);

-- ---------- BACKFILL (antes dos triggers) ----------
insert into clientes (empresa_id, telefone, nome, endereco, bairro_id)
select distinct on (empresa_id, tel) empresa_id, tel, nullif(trim(cliente_nome), ''), endereco, bairro_id
from (select *, normalizar_telefone(cliente_telefone) as tel from pedidos
      where origem in ('web', 'balcao') and tipo <> 'mesa') p
where tel is not null
order by empresa_id, tel, created_at desc;

update pedidos p set cliente_id = c.id
from clientes c
where c.empresa_id = p.empresa_id and c.telefone = normalizar_telefone(p.cliente_telefone)
  and p.origem in ('web', 'balcao') and p.tipo <> 'mesa';

-- ---------- TOTAIS DO CLIENTE ----------
create or replace function public._recalcular_cliente(p_cliente uuid)
returns void
language sql security definer set search_path = public
as $$
  update clientes c set total_pedidos = x.n, total_gasto = x.v, primeiro_pedido = x.primeiro, ultimo_pedido = x.ultimo
  from (select count(*) as n, coalesce(sum(total), 0) as v, min(created_at) as primeiro, max(created_at) as ultimo
        from pedidos where cliente_id = p_cliente and status <> 'cancelado' and not aceite_pendente) x
  where c.id = p_cliente;
$$;
revoke all on function public._recalcular_cliente(uuid) from public, anon, authenticated;

select _recalcular_cliente(id) from clientes;

-- Pedido web/balcão com telefone: upsert do cliente (nome/endereço mais recentes) e liga o pedido a ele.
create or replace function public._pedido_cliente()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_tel text := normalizar_telefone(new.cliente_telefone);
begin
  if new.origem in ('web', 'balcao') and new.tipo <> 'mesa' and v_tel is not null then
    insert into clientes (empresa_id, telefone, nome, endereco, bairro_id)
    values (new.empresa_id, v_tel, nullif(trim(new.cliente_nome), ''), new.endereco, new.bairro_id)
    on conflict (empresa_id, telefone) do update set
      nome      = coalesce(excluded.nome, clientes.nome),
      endereco  = coalesce(excluded.endereco, clientes.endereco),
      bairro_id = coalesce(excluded.bairro_id, clientes.bairro_id)
    returning id into new.cliente_id;
  end if;
  return new;
end;
$$;
revoke all on function public._pedido_cliente() from public, anon, authenticated;
create trigger pedidos_cliente before insert on pedidos
  for each row execute function public._pedido_cliente();

-- Contadores: recalcula quando muda status (cancelar), total ou cliente.
create or replace function public._pedido_cliente_totais()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if new.cliente_id is not null then perform _recalcular_cliente(new.cliente_id); end if;
  if tg_op = 'UPDATE' and old.cliente_id is not null and old.cliente_id is distinct from new.cliente_id then
    perform _recalcular_cliente(old.cliente_id);
  end if;
  return null;
end;
$$;
revoke all on function public._pedido_cliente_totais() from public, anon, authenticated;
create trigger pedidos_cliente_totais after insert or update of status, total, cliente_id on pedidos
  for each row execute function public._pedido_cliente_totais();

-- Checkout: dados salvos do mesmo telefone (só nome, endereço e bairro).
create or replace function public.cliente_por_telefone(p_empresa_id uuid, p_telefone text)
returns json
language sql stable security definer set search_path = public
as $$
  select json_build_object('nome', c.nome, 'endereco', c.endereco, 'bairro_id', c.bairro_id)
  from clientes c
  where c.empresa_id = p_empresa_id and c.telefone = normalizar_telefone(p_telefone) and empresa_liberada(p_empresa_id);
$$;
grant execute on function public.cliente_por_telefone(uuid, text) to anon, authenticated;

-- ---------- CUPOM: validação e desconto (100% no banco) ----------
-- Erro em texto amigável se não valer. p_travar: trava a linha do cupom (criação do pedido).
create or replace function public._calcular_cupom(p_empresa uuid, p_codigo text, p_subtotal numeric, p_taxa numeric,
                                                  p_tipo tipo_pedido, p_telefone text, p_travar boolean)
returns table (cupom_id uuid, desconto numeric)
language plpgsql security definer set search_path = public
as $$
declare
  v_cup  cupons%rowtype;
  v_desc numeric(10,2);
begin
  if p_travar then
    select * into v_cup from cupons where empresa_id = p_empresa and codigo = upper(trim(p_codigo)) for update;
  else
    select * into v_cup from cupons where empresa_id = p_empresa and codigo = upper(trim(p_codigo));
  end if;
  if not found or not v_cup.ativo then raise exception 'Cupom inválido'; end if;
  if v_cup.validade is not null and v_cup.validade <= now() then raise exception 'Este cupom expirou'; end if;
  if v_cup.usos_max is not null and v_cup.usos >= v_cup.usos_max then raise exception 'Este cupom já foi usado'; end if;
  if v_cup.cliente_id is not null and not exists (
    select 1 from clientes
    where id = v_cup.cliente_id and empresa_id = p_empresa
      and telefone = normalizar_telefone(p_telefone)
  ) then
    raise exception 'Este cupom é exclusivo de outro cliente';
  end if;
  if p_subtotal < v_cup.pedido_minimo then raise exception 'Pedido mínimo para este cupom: R$ %', v_cup.pedido_minimo; end if;
  if v_cup.tipo = 'frete_gratis' and p_tipo <> 'entrega' then raise exception 'Cupom de frete grátis só vale para entrega'; end if;

  v_desc := case v_cup.tipo
    when 'percentual' then round(p_subtotal * v_cup.valor / 100, 2)
    when 'valor' then v_cup.valor
    else p_taxa
  end;
  return query select v_cup.id, least(v_desc, p_subtotal);   -- desconto nunca maior que o subtotal
end;
$$;
revoke all on function public._calcular_cupom(uuid, text, numeric, numeric, tipo_pedido, text, boolean) from public, anon, authenticated;

-- Pré-validação ao vivo no checkout (não reserva o cupom; a criação do pedido valida de novo).
create or replace function public.validar_cupom(p_empresa_id uuid, p_codigo text, p_subtotal numeric, p_tipo tipo_pedido,
                                                p_bairro_id uuid default null, p_telefone text default null)
returns json
language plpgsql stable security definer set search_path = public
as $$
declare
  v_taxa numeric(10,2) := 0;
  v_res  record;
begin
  if p_tipo = 'entrega' then
    select taxa into v_taxa from bairros where id = p_bairro_id and empresa_id = p_empresa_id and ativo;
  end if;
  select * into v_res from _calcular_cupom(p_empresa_id, p_codigo, coalesce(p_subtotal, 0), coalesce(v_taxa, 0),
                                           p_tipo, p_telefone, false);
  return json_build_object('ok', true, 'codigo', upper(trim(p_codigo)), 'desconto', v_res.desconto);
exception when raise_exception then
  return json_build_object('ok', false, 'erro', sqlerrm);
end;
$$;
grant execute on function public.validar_cupom(uuid, text, numeric, tipo_pedido, uuid, text) to anon, authenticated;

-- ---------- RPCs DE PEDIDO COM CUPOM ----------
drop function if exists public.criar_pedido_publico(text, tipo_pedido, jsonb, text, text, forma_pagamento, text, uuid, text, numeric);
drop function if exists public.criar_pedido_balcao(uuid, tipo_pedido, jsonb, text, text, text, uuid, text, forma_pagamento, numeric);
drop function if exists public._criar_pedido_externo(uuid, tipo_pedido, jsonb, text, text, text, uuid, text, forma_pagamento, numeric, origem_pedido, boolean);

-- Mesmo corpo da 007 + cupom (desconto no total, uso incrementado na mesma transação, conversão do recuperador).
create or replace function public._criar_pedido_externo(
  p_empresa          uuid,
  p_tipo             tipo_pedido,
  p_itens            jsonb,
  p_cliente_nome     text,
  p_cliente_telefone text,
  p_endereco         text,
  p_bairro_id        uuid,
  p_observacao       text,
  p_forma            forma_pagamento,
  p_troco_para       numeric,
  p_origem           origem_pedido,
  p_exige_cliente    boolean,
  p_cupom            text
)
returns json
language plpgsql security definer set search_path = public
as $$
declare
  v_bairro  bairros%rowtype;
  v_numero  integer;
  v_pedido  uuid;
  v_sub     numeric(10,2);
  v_taxa    numeric(10,2) := 0;
  v_cupom   uuid;
  v_desc    numeric(10,2) := 0;
  v_total   numeric(10,2);
begin
  if p_tipo = 'mesa' then raise exception 'Tipo inválido'; end if;
  if p_exige_cliente and (coalesce(trim(p_cliente_nome), '') = '' or coalesce(trim(p_cliente_telefone), '') = '') then
    raise exception 'Informe nome e telefone';
  end if;
  if p_forma is not null and not exists (
    select 1 from empresas where id = p_empresa and p_forma::text = any(formas_pagamento)
  ) then
    raise exception 'Forma de pagamento não aceita por esta loja';
  end if;
  if p_troco_para is not null and p_forma is distinct from 'dinheiro' then
    raise exception 'Troco só vale para pagamento em dinheiro';
  end if;

  if p_tipo = 'entrega' then
    select * into v_bairro from bairros where id = p_bairro_id and empresa_id = p_empresa and ativo;
    if not found then raise exception 'Bairro não atendido'; end if;
    if coalesce(trim(p_endereco), '') = '' then raise exception 'Informe o endereço'; end if;
    v_taxa := v_bairro.taxa;
  end if;

  update empresas set ultimo_pedido = ultimo_pedido + 1 where id = p_empresa returning ultimo_pedido into v_numero;

  insert into pedidos (empresa_id, numero, tipo, cliente_nome, cliente_telefone, endereco, bairro_id, bairro_nome,
                       taxa_entrega, observacao, forma_pagamento, troco_para, origem)
  values (p_empresa, v_numero, p_tipo, nullif(trim(p_cliente_nome), ''), nullif(trim(p_cliente_telefone), ''),
          case when p_tipo = 'entrega' then trim(p_endereco) end, v_bairro.id, v_bairro.nome,
          v_taxa, nullif(trim(p_observacao), ''), p_forma, p_troco_para, p_origem)
  returning id into v_pedido;

  v_sub := _adicionar_itens(v_pedido, p_empresa, p_itens);

  if p_tipo = 'entrega' and v_sub < v_bairro.pedido_minimo then
    raise exception 'Pedido mínimo para este bairro: R$ %', v_bairro.pedido_minimo;
  end if;

  if coalesce(trim(p_cupom), '') <> '' then
    select c.cupom_id, c.desconto into v_cupom, v_desc
    from _calcular_cupom(p_empresa, p_cupom, v_sub, v_taxa, p_tipo, p_cliente_telefone, true) c;
    update cupons set usos = usos + 1 where id = v_cupom;
    update recuperador_envios set convertido_pedido_id = v_pedido
    where cupom_id = v_cupom and status = 'enviado' and convertido_pedido_id is null;
  end if;
  v_total := v_sub + v_taxa - v_desc;

  if p_troco_para is not null and p_troco_para < v_total then
    raise exception 'O troco deve ser para um valor maior ou igual ao total (R$ %)', v_total;
  end if;

  update pedidos set subtotal = v_sub, total = v_total, cupom_id = v_cupom, desconto = v_desc where id = v_pedido;

  return json_build_object('id', v_pedido, 'numero', v_numero, 'subtotal', v_sub,
                           'taxa_entrega', v_taxa, 'desconto', v_desc, 'total', v_total);
end;
$$;
revoke all on function public._criar_pedido_externo(uuid, tipo_pedido, jsonb, text, text, text, uuid, text, forma_pagamento, numeric, origem_pedido, boolean, text)
  from public, anon, authenticated;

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
  p_cupom            text default null
)
returns json
language plpgsql security definer set search_path = public
as $$
declare
  v_emp empresas%rowtype;
  v_pedido json;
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
  if p_tipo in ('entrega', 'retirada') then
    update pedidos set status = 'novo', aceite_pendente = true where id = (v_pedido ->> 'id')::uuid;
  end if;
  return v_pedido;
end;
$$;
grant execute on function public.criar_pedido_publico(text, tipo_pedido, jsonb, text, text, forma_pagamento, text, uuid, text, numeric, text)
  to anon, authenticated;

create or replace function public.criar_pedido_balcao(
  p_empresa_id       uuid,
  p_tipo             tipo_pedido,
  p_itens            jsonb,
  p_cliente_nome     text default null,
  p_cliente_telefone text default null,
  p_endereco         text default null,
  p_bairro_id        uuid default null,
  p_observacao       text default null,
  p_forma_pagamento  forma_pagamento default null,
  p_troco_para       numeric default null,
  p_cupom            text default null
)
returns json
language plpgsql security definer set search_path = public
as $$
begin
  if not e_membro(p_empresa_id, '{dono,caixa}') then raise exception 'Sem permissão'; end if;
  return _criar_pedido_externo(p_empresa_id, p_tipo, p_itens, p_cliente_nome, p_cliente_telefone, p_endereco,
                               p_bairro_id, p_observacao, p_forma_pagamento, p_troco_para, 'balcao',
                               p_tipo = 'entrega', p_cupom);
end;
$$;
grant execute on function public.criar_pedido_balcao(uuid, tipo_pedido, jsonb, text, text, text, uuid, text, forma_pagamento, numeric, text)
  to authenticated;

-- Cancelar devolve o uso do cupom (e desfaz a conversão do recuperador). Mesmo corpo da 003 + cupom.
create or replace function public.cancelar_pedido(p_id uuid)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_ped pedidos%rowtype;
begin
  select * into v_ped from pedidos where id = p_id for update;
  if not found then raise exception 'Pedido não encontrado'; end if;
  if not e_membro(v_ped.empresa_id, '{dono,caixa}') then raise exception 'Sem permissão'; end if;
  if v_ped.status = 'cancelado' then return; end if;

  if v_ped.comanda_id is not null then
    update comandas set total = greatest(total - v_ped.total, 0)
    where id = v_ped.comanda_id and status = 'aberta';
    if not found then raise exception 'Comanda já fechada'; end if;
  end if;
  if v_ped.cupom_id is not null then
    update cupons set usos = greatest(usos - 1, 0) where id = v_ped.cupom_id;
    update recuperador_envios set convertido_pedido_id = null where convertido_pedido_id = p_id;
  end if;

  update pedidos set status = 'cancelado' where id = p_id;
end;
$$;

-- Confirmação do pedido: + desconto e código do cupom.
create or replace function public.ver_pedido_publico(p_slug text, p_id uuid)
returns json
language sql stable security definer set search_path = public
as $$
  select json_build_object(
    'numero', p.numero, 'tipo', p.tipo, 'status', p.status, 'bairro_nome', p.bairro_nome,
    'taxa', p.taxa_entrega, 'subtotal', p.subtotal, 'total', p.total, 'created_at', p.created_at,
    'forma_pagamento', p.forma_pagamento, 'troco_para', p.troco_para, 'pago', p.pago,
    'desconto', p.desconto, 'cupom', (select codigo from cupons where id = p.cupom_id),
    'itens', coalesce((
      select json_agg(json_build_object('nome', i.nome, 'preco', i.preco,
                                        'quantidade', i.quantidade, 'observacao', i.observacao))
      from pedido_itens i where i.pedido_id = p.id
    ), '[]'::json)
  )
  from pedidos p join empresas e on e.id = p.empresa_id
  where p.id = p_id and e.slug = p_slug and p.tipo <> 'mesa';
$$;

-- ---------- RECUPERADOR ----------
create table recuperador_config (
  empresa_id        uuid primary key references empresas(id) on delete cascade,
  ativo             boolean not null default false,
  dias_sem_comprar  integer not null default 7 check (dias_sem_comprar between 1 and 365),
  tipo_oferta       text not null default 'percentual' check (tipo_oferta in ('percentual', 'valor', 'frete_gratis')),
  valor_oferta      numeric(10,2) not null default 15 check (valor_oferta >= 0),
  pedido_minimo     numeric(10,2) not null default 0 check (pedido_minimo >= 0),
  validade_dias     integer not null default 5 check (validade_dias between 1 and 90),
  intervalo_dias    integer not null default 30 check (intervalo_dias between 1 and 365),
  limite_dia        integer not null default 20 check (limite_dia between 1 and 200),
  janela_inicio     time not null default '10:00',
  janela_fim        time not null default '20:00',
  mensagem          text,                       -- null = texto padrão (lib/recuperador.ts)
  check (tipo_oferta <> 'percentual' or valor_oferta <= 100),
  check (janela_inicio < janela_fim)
);

create table recuperador_envios (
  id                    uuid primary key default gen_random_uuid(),
  empresa_id            uuid not null references empresas(id) on delete cascade,
  cliente_id            uuid not null references clientes(id) on delete cascade,
  cupom_id              uuid references cupons(id) on delete set null,
  enviado_em            timestamptz not null default now(),
  status                text not null default 'pendente' check (status in ('pendente', 'enviado', 'falhou')),
  erro                  text,
  convertido_pedido_id  uuid references pedidos(id) on delete set null
);
create index recuperador_envios_empresa on recuperador_envios (empresa_id, enviado_em desc);
create index recuperador_envios_cupom on recuperador_envios (cupom_id);

alter table recuperador_config enable row level security;
alter table recuperador_envios enable row level security;
create policy "dono gerencia recuperador" on recuperador_config for all using (e_membro(empresa_id, '{dono}'))
  with check (e_membro(empresa_id, '{dono}'));
create policy "dono le envios" on recuperador_envios for select using (e_membro(empresa_id, '{dono}'));

-- Empresas que podem receber envio agora: recuperador ligado, liberada e WhatsApp conectado (só service role).
create or replace function public.recuperador_empresas()
returns table (empresa_id uuid, instancia text, slug text, nome text, enviados_hoje bigint)
language sql stable security definer set search_path = public
as $$
  select e.id, w.instancia, e.slug, e.nome,
         (select count(*) from recuperador_envios r
          where r.empresa_id = e.id
            and r.status <> 'falhou'
            and r.enviado_em >= (date_trunc('day', now() at time zone 'America/Cuiaba') at time zone 'America/Cuiaba'))
  from recuperador_config c
  join empresas e on e.id = c.empresa_id
  join whatsapp_conexoes w on w.empresa_id = e.id and w.status = 'conectado'
  where c.ativo and e.ativo and empresa_liberada(e.id);
$$;
revoke all on function public.recuperador_empresas() from public, anon, authenticated;
grant execute on function public.recuperador_empresas() to service_role;

-- Clientes elegíveis (só service role). A reserva confere tudo de novo com trava.
create or replace function public.recuperador_elegiveis(p_empresa uuid, p_limite integer)
returns table (cliente_id uuid)
language sql stable security definer set search_path = public
as $$
  select c.id
  from clientes c join recuperador_config cfg on cfg.empresa_id = c.empresa_id
  where c.empresa_id = p_empresa and c.total_pedidos >= 1 and not c.optout_ofertas
    and c.ultimo_pedido < now() - make_interval(days => cfg.dias_sem_comprar)
    and (c.ultimo_recuperador_em is null or c.ultimo_recuperador_em < now() - make_interval(days => cfg.intervalo_dias))
  order by c.ultimo_pedido desc
  limit p_limite;
$$;
revoke all on function public.recuperador_elegiveis(uuid, integer) from public, anon, authenticated;
grant execute on function public.recuperador_elegiveis(uuid, integer) to service_role;

-- Reserva um envio: confere elegibilidade com trava, gera cupom exclusivo de uso único e registra o envio.
-- Idempotente entre execuções simultâneas: o segundo a chegar vê ultimo_recuperador_em recente e desiste (null).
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
revoke all on function public.recuperador_reservar(uuid, uuid) from public, anon, authenticated;
grant execute on function public.recuperador_reservar(uuid, uuid) to service_role;

-- Métricas do recuperador (dono): conversão = pedido não cancelado com o cupom enviado.
create or replace function public.recuperador_metricas(p_empresa_id uuid, p_dias integer default 30)
returns json
language plpgsql stable security definer set search_path = public
as $$
begin
  if not e_membro(p_empresa_id, '{dono}') then raise exception 'Sem permissão'; end if;
  return (
    with envios as (
      select * from recuperador_envios
      where empresa_id = p_empresa_id and status = 'enviado' and enviado_em >= now() - make_interval(days => p_dias)
    ),
    convertidos as (
      select p.total from envios e join pedidos p on p.id = e.convertido_pedido_id
      where p.status <> 'cancelado' and not p.aceite_pendente
    )
    select json_build_object(
      'enviados', (select count(*) from envios),
      'convertidos', (select count(*) from convertidos),
      'faturamento', coalesce((select sum(total) from convertidos), 0)
    )
  );
end;
$$;
grant execute on function public.recuperador_metricas(uuid, integer) to authenticated;

-- ---------- RELATÓRIO: + total de descontos ----------
-- Mesmo corpo da 009 + 'descontos' e 'pedidos_com_cupom'.
create or replace function public.relatorio_vendas(p_empresa_id uuid, p_inicio timestamptz, p_fim timestamptz,
                                                   p_tz text default 'America/Cuiaba', p_virada time default '00:00')
returns json
language plpgsql stable security definer set search_path = public
as $$
begin
  perform _membro_caixa(p_empresa_id);
  return (
    with base as (
      select * from pedidos
      where empresa_id = p_empresa_id and created_at >= p_inicio and created_at < p_fim
    ),
    validos as (select * from base where status <> 'cancelado' and not aceite_pendente)
    select json_build_object(
      'faturamento', coalesce((select sum(total) from validos), 0),
      'pedidos', (select count(*) from validos),
      'ticket_medio', coalesce((select round(avg(total), 2) from validos), 0),
      'cancelados', (select count(*) from base where status = 'cancelado'),
      'valor_cancelado', coalesce((select sum(total) from base where status = 'cancelado'), 0),
      'descontos', coalesce((select sum(desconto) from validos), 0),
      'pedidos_com_cupom', (select count(*) from validos where cupom_id is not null),
      'por_forma', coalesce((
        select json_agg(json_build_object('forma', f, 'valor', v, 'pedidos', n) order by v desc)
        from (select coalesce(forma_pagamento::text, 'a_definir') f, sum(total) v, count(*) n from validos group by 1) x
      ), '[]'::json),
      'por_tipo', coalesce((
        select json_agg(json_build_object('tipo', t, 'valor', v, 'pedidos', n) order by v desc)
        from (select tipo::text t, sum(total) v, count(*) n from validos group by 1) x
      ), '[]'::json),
      'por_origem', coalesce((
        select json_agg(json_build_object('origem', o, 'valor', v, 'pedidos', n) order by v desc)
        from (select origem::text o, sum(total) v, count(*) n from validos group by 1) x
      ), '[]'::json),
      'top_produtos', coalesce((
        select json_agg(json_build_object('nome', nome, 'quantidade', q, 'valor', v) order by q desc, v desc)
        from (
          select i.nome, sum(i.quantidade) q, sum(i.preco * i.quantidade) v
          from pedido_itens i join validos p on p.id = i.pedido_id
          group by coalesce(i.item_id::text, i.nome), i.nome
          order by q desc, v desc limit 10
        ) x
      ), '[]'::json),
      'por_hora', coalesce((
        select json_agg(json_build_object('hora', h, 'valor', v, 'pedidos', n) order by h)
        from (select extract(hour from created_at at time zone p_tz)::int h, sum(total) v, count(*) n from validos group by 1) x
      ), '[]'::json),
      'por_dia', coalesce((
        select json_agg(json_build_object('dia', d, 'valor', v, 'pedidos', n) order by d)
        from (select ((created_at at time zone p_tz) - p_virada::interval)::date d, sum(total) v, count(*) n from validos group by 1) x
      ), '[]'::json)
    )
  );
end;
$$;

-- ---------- AGENDAMENTO (rodar à parte, trocando DOMINIO e SEGREDO) ----------
-- Precisa das extensões pg_cron e pg_net (Database > Extensions). A cada 10 min:
--   select cron.schedule('recuperador', '*/10 * * * *', $cron$
--     select net.http_post(
--       url := 'https://DOMINIO/api/recuperador/processar?secret=SEGREDO',
--       headers := '{"Content-Type": "application/json"}'::jsonb,
--       body := '{}'::jsonb,
--       timeout_milliseconds := 120000
--     );
--   $cron$);

-- 014: opções de ponto da carne por item e snapshot da escolha em pedido_itens.
-- Aplicar depois da 013. As RPCs de pedido mantêm suas assinaturas atuais, inclusive p_cupom.

alter table public.itens
  add column ponto_carne_ativo boolean not null default false,
  add column ponto_carne_opcoes text[] not null
    default array['Mal passado', 'Ao ponto', 'Bem passado']::text[],
  add column ponto_carne_obrigatorio boolean not null default false,
  add constraint itens_ponto_carne_opcoes_validas
    check (cardinality(ponto_carne_opcoes) between 1 and 10);

alter table public.pedido_itens
  add column ponto_carne text;

-- Atualiza a rotina comum a pedidos web, balcão e mesa/garçom.
create or replace function public._adicionar_itens(p_pedido uuid, p_empresa uuid, p_itens jsonb)
returns numeric
language plpgsql security definer set search_path = public
as $$
declare
  v_el    jsonb;
  v_item  itens%rowtype;
  v_qtd   integer;
  v_ponto text;
  v_sub   numeric(10,2) := 0;
begin
  if p_itens is null or jsonb_array_length(p_itens) = 0 then
    raise exception 'Pedido sem itens';
  end if;

  for v_el in select * from jsonb_array_elements(p_itens) loop
    v_qtd := coalesce((v_el->>'quantidade')::integer, 1);
    if v_qtd <= 0 then raise exception 'Quantidade inválida'; end if;

    select * into v_item from itens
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

    insert into pedido_itens (pedido_id, empresa_id, item_id, nome, preco, quantidade, observacao, ponto_carne)
    values (p_pedido, p_empresa, v_item.id, v_item.nome, v_item.preco, v_qtd,
            nullif(v_el->>'observacao', ''), v_ponto);

    v_sub := v_sub + v_item.preco * v_qtd;
  end loop;

  return v_sub;
end;
$$;
revoke all on function public._adicionar_itens(uuid, uuid, jsonb) from public, anon, authenticated;

-- Inclui a escolha no resumo público; pedidos antigos retornam null neste campo.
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
                                        'ponto_carne', i.ponto_carne))
      from pedido_itens i where i.pedido_id = p.id
    ), '[]'::json)
  )
  from pedidos p join empresas e on e.id = p.empresa_id
  where p.id = p_id and e.slug = p_slug and p.tipo <> 'mesa';
$$;

-- 016: controle de estoque por quantidade, sem custo ou valor contábil.

create table public.estoque_itens (
  item_id uuid primary key references public.itens(id) on delete cascade,
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  controlado boolean not null default false,
  quantidade integer not null default 0 check (quantidade >= 0),
  minimo integer not null default 0 check (minimo >= 0),
  indisponivel_zerado boolean not null default false,
  bloqueio_automatico boolean not null default false
);
create index estoque_itens_empresa on public.estoque_itens (empresa_id, controlado, item_id);

create table public.estoque_movimentacoes (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  item_id uuid references public.itens(id) on delete set null,
  item_nome text not null,
  pedido_id uuid references public.pedidos(id) on delete set null,
  tipo text not null check (tipo in ('entrada', 'saida_manual', 'perda', 'ajuste', 'venda', 'devolucao_cancelamento')),
  quantidade integer not null check (quantidade <> 0),
  saldo_resultante integer not null check (saldo_resultante >= 0),
  usuario_id uuid references auth.users(id) on delete set null,
  usuario_nome text not null,
  observacao text,
  created_at timestamptz not null default now()
);
create index estoque_movimentacoes_item_data on public.estoque_movimentacoes (empresa_id, item_id, created_at desc);
create unique index estoque_movimentacoes_venda_unica
  on public.estoque_movimentacoes (pedido_id, item_id) where tipo = 'venda' and pedido_id is not null and item_id is not null;
create unique index estoque_movimentacoes_devolucao_unica
  on public.estoque_movimentacoes (pedido_id, item_id) where tipo = 'devolucao_cancelamento' and pedido_id is not null and item_id is not null;

alter table public.estoque_itens enable row level security;
alter table public.estoque_movimentacoes enable row level security;
create policy "equipe le estoque" on public.estoque_itens for select using (public.e_membro(empresa_id));
create policy "equipe le historico estoque" on public.estoque_movimentacoes for select using (public.e_membro(empresa_id));
revoke all on public.estoque_itens, public.estoque_movimentacoes from public, anon, authenticated;
grant select on public.estoque_itens, public.estoque_movimentacoes to authenticated;

-- Pedidos públicos de entrega/retirada precisam estar pendentes antes da inserção dos itens.
create or replace function public._pedido_estoque_aguarda_aceite()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if new.origem = 'web' and new.tipo in ('entrega', 'retirada') then
    new.aceite_pendente := true;
  end if;
  return new;
end;
$$;
revoke all on function public._pedido_estoque_aguarda_aceite() from public, anon, authenticated;
create trigger pedidos_estoque_aguarda_aceite
  before insert on public.pedidos
  for each row execute function public._pedido_estoque_aguarda_aceite();

create or replace function public._pedido_exige_baixa_estoque()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if old.aceite_pendente and not new.aceite_pendente and new.status <> 'cancelado'
    and exists (
      select 1 from public.pedido_itens pi
      join public.estoque_itens ei on ei.item_id = pi.item_id and ei.controlado
      where pi.pedido_id = old.id
    )
    and not exists (
      select 1 from public.estoque_movimentacoes
      where pedido_id = old.id and tipo = 'venda'
    ) then
    raise exception 'Confirme o pedido pela ação de aceite para baixar o estoque';
  end if;
  return new;
end;
$$;
revoke all on function public._pedido_exige_baixa_estoque() from public, anon, authenticated;
create trigger pedidos_exige_baixa_estoque
  before update of aceite_pendente on public.pedidos
  for each row execute function public._pedido_exige_baixa_estoque();

create or replace function public._estoque_sincronizar_disponibilidade()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_disponivel boolean;
begin
  select disponivel into v_disponivel from public.itens where id = new.item_id;
  if not found then return null; end if;

  if new.controlado and new.indisponivel_zerado and new.quantidade = 0 then
    if v_disponivel then
      update public.itens set disponivel = false where id = new.item_id;
      update public.estoque_itens set bloqueio_automatico = true
      where item_id = new.item_id and not bloqueio_automatico;
    end if;
  elsif new.bloqueio_automatico then
    update public.itens set disponivel = true where id = new.item_id;
    update public.estoque_itens set bloqueio_automatico = false
    where item_id = new.item_id and bloqueio_automatico;
  end if;
  return null;
end;
$$;
revoke all on function public._estoque_sincronizar_disponibilidade() from public, anon, authenticated;
create trigger estoque_sincronizar_disponibilidade
  after insert or update of controlado, quantidade, indisponivel_zerado on public.estoque_itens
  for each row execute function public._estoque_sincronizar_disponibilidade();

create or replace function public._estoque_proteger_disponibilidade()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if new.disponivel then
    perform 1 from public.estoque_itens
    where item_id = new.id and controlado and indisponivel_zerado and quantidade = 0;
    if found then new.disponivel := false; end if;
  end if;
  return new;
end;
$$;
revoke all on function public._estoque_proteger_disponibilidade() from public, anon, authenticated;
create trigger itens_proteger_disponibilidade_estoque
  before update of disponivel on public.itens
  for each row execute function public._estoque_proteger_disponibilidade();

create or replace function public.configurar_estoque_item(
  p_item_id uuid,
  p_controlado boolean,
  p_minimo integer,
  p_indisponivel_zerado boolean
)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_empresa uuid;
begin
  if p_controlado is null or p_indisponivel_zerado is null then raise exception 'Configuração de estoque inválida'; end if;
  if p_minimo is null or p_minimo < 0 then raise exception 'A quantidade mínima não pode ser negativa'; end if;
  select empresa_id into v_empresa from public.itens where id = p_item_id;
  if not found then raise exception 'Item não encontrado'; end if;
  if not public.e_membro(v_empresa, '{dono}') then raise exception 'Sem permissão'; end if;

  insert into public.estoque_itens (item_id, empresa_id, controlado, minimo, indisponivel_zerado)
  values (p_item_id, v_empresa, p_controlado, p_minimo, p_indisponivel_zerado)
  on conflict (item_id) do update
    set controlado = excluded.controlado,
        minimo = excluded.minimo,
        indisponivel_zerado = excluded.indisponivel_zerado
    where public.estoque_itens.empresa_id = excluded.empresa_id;
end;
$$;
revoke all on function public.configurar_estoque_item(uuid, boolean, integer, boolean) from public, anon, authenticated;
grant execute on function public.configurar_estoque_item(uuid, boolean, integer, boolean) to authenticated;

create or replace function public.registrar_movimentacao_estoque(
  p_item_id uuid,
  p_tipo text,
  p_quantidade integer,
  p_observacao text default null
)
returns integer
language plpgsql security definer set search_path = public
as $$
declare
  v_estoque public.estoque_itens%rowtype;
  v_item_nome text;
  v_delta integer;
  v_novo integer;
  v_usuario_nome text;
begin
  if p_tipo is null or p_tipo not in ('entrada', 'saida_manual', 'perda', 'ajuste') then
    raise exception 'Tipo de movimentação inválido';
  end if;
  if p_quantidade is null or p_quantidade < 0 or (p_tipo <> 'ajuste' and p_quantidade = 0) then
    raise exception 'Informe uma quantidade válida';
  end if;

  select * into v_estoque from public.estoque_itens where item_id = p_item_id for update;
  if not found then raise exception 'Estoque não configurado para este item'; end if;
  if not v_estoque.controlado then raise exception 'O controle de estoque está desativado para este item'; end if;
  if not public.e_membro(v_estoque.empresa_id, '{dono}') then raise exception 'Sem permissão'; end if;

  select nome into v_item_nome from public.itens where id = p_item_id;
  if not found then raise exception 'Item não encontrado'; end if;
  v_delta := case p_tipo
    when 'entrada' then p_quantidade
    when 'saida_manual' then -p_quantidade
    when 'perda' then -p_quantidade
    else p_quantidade - v_estoque.quantidade
  end;
  v_novo := v_estoque.quantidade + v_delta;
  if v_novo < 0 then
    raise exception 'Saldo insuficiente para "%": disponível %, solicitado %',
      v_item_nome, v_estoque.quantidade, p_quantidade;
  end if;
  if v_delta = 0 then return v_estoque.quantidade; end if;

  update public.estoque_itens set quantidade = v_novo where item_id = p_item_id;
  select nome into v_usuario_nome from public.membros
  where empresa_id = v_estoque.empresa_id and user_id = auth.uid() and ativo limit 1;
  insert into public.estoque_movimentacoes
    (empresa_id, item_id, item_nome, tipo, quantidade, saldo_resultante, usuario_id, usuario_nome, observacao)
  values
    (v_estoque.empresa_id, p_item_id, v_item_nome, p_tipo, v_delta, v_novo, auth.uid(),
     coalesce(v_usuario_nome, 'Sistema'), nullif(trim(p_observacao), ''));
  return v_novo;
end;
$$;
revoke all on function public.registrar_movimentacao_estoque(uuid, text, integer, text) from public, anon, authenticated;
grant execute on function public.registrar_movimentacao_estoque(uuid, text, integer, text) to authenticated;

create or replace function public._estoque_processar_pedido(p_pedido uuid, p_consumir boolean)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_ped public.pedidos%rowtype;
  v_linha record;
  v_estoque public.estoque_itens%rowtype;
  v_item_nome text;
  v_item_disponivel boolean;
  v_novo integer;
  v_usuario_nome text;
begin
  select * into v_ped from public.pedidos where id = p_pedido for update;
  if not found then raise exception 'Pedido não encontrado'; end if;

  if p_consumir and exists (
    select 1 from public.estoque_movimentacoes
    where pedido_id = p_pedido and tipo = 'venda'
  ) then return; end if;

  -- A primeira passagem bloqueia todos os estoques em ordem estável e valida o pedido
  -- antes de qualquer baixa, evitando saldo parcial e venda simultânea da última unidade.
  for v_linha in
    select pi.item_id, sum(pi.quantidade)::integer as quantidade
    from public.pedido_itens pi
    join public.estoque_itens ei on ei.item_id = pi.item_id and ei.controlado
    where pi.pedido_id = p_pedido and pi.item_id is not null
    group by pi.item_id
    order by pi.item_id
  loop
    select * into v_estoque from public.estoque_itens
    where item_id = v_linha.item_id and controlado for update;
    select nome, disponivel into v_item_nome, v_item_disponivel from public.itens
    where id = v_linha.item_id;
    if not v_item_disponivel then
      raise exception using errcode = 'PZ001',
        message = format('Item indisponível: %s', coalesce(v_item_nome, 'item removido'));
    end if;
    if v_estoque.quantidade < v_linha.quantidade then
      select nome into v_item_nome from public.itens where id = v_linha.item_id;
      raise exception using
        errcode = 'PZ001',
        message = format('Estoque insuficiente para "%s": disponível %s, solicitado %s',
                         coalesce(v_item_nome, 'item removido'), v_estoque.quantidade, v_linha.quantidade);
    end if;
  end loop;

  if not p_consumir then return; end if;

  for v_linha in
    select pi.item_id, sum(pi.quantidade)::integer as quantidade
    from public.pedido_itens pi
    join public.estoque_itens ei on ei.item_id = pi.item_id and ei.controlado
    where pi.pedido_id = p_pedido and pi.item_id is not null
    group by pi.item_id
    order by pi.item_id
  loop
    select * into v_estoque from public.estoque_itens where item_id = v_linha.item_id;
    v_novo := v_estoque.quantidade - v_linha.quantidade;
    update public.estoque_itens set quantidade = v_novo where item_id = v_linha.item_id;
    select nome into v_item_nome from public.itens where id = v_linha.item_id;
    select nome into v_usuario_nome from public.membros
    where empresa_id = v_ped.empresa_id and user_id = auth.uid() and ativo limit 1;
    insert into public.estoque_movimentacoes
      (empresa_id, item_id, item_nome, pedido_id, tipo, quantidade, saldo_resultante, usuario_id, usuario_nome)
    values
      (v_ped.empresa_id, v_linha.item_id, coalesce(v_item_nome, 'Item removido'), p_pedido, 'venda',
       -v_linha.quantidade, v_novo, auth.uid(), coalesce(v_usuario_nome, 'Sistema'));
  end loop;
end;
$$;
revoke all on function public._estoque_processar_pedido(uuid, boolean) from public, anon, authenticated;

create or replace function public._estoque_devolver_pedido(p_pedido uuid)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_ped public.pedidos%rowtype;
  v_venda record;
  v_estoque public.estoque_itens%rowtype;
  v_novo integer;
  v_usuario_nome text;
begin
  select * into v_ped from public.pedidos where id = p_pedido for update;
  if not found then raise exception 'Pedido não encontrado'; end if;

  for v_venda in
    select m.item_id, m.item_nome, -m.quantidade as quantidade
    from public.estoque_movimentacoes m
    where m.pedido_id = p_pedido and m.tipo = 'venda' and m.item_id is not null
      and not exists (
        select 1 from public.estoque_movimentacoes d
        where d.pedido_id = m.pedido_id and d.item_id = m.item_id and d.tipo = 'devolucao_cancelamento'
      )
    order by m.item_id
  loop
    select * into v_estoque from public.estoque_itens where item_id = v_venda.item_id for update;
    if not found then continue; end if;
    v_novo := v_estoque.quantidade + v_venda.quantidade;
    update public.estoque_itens set quantidade = v_novo where item_id = v_venda.item_id;
    select nome into v_usuario_nome from public.membros
    where empresa_id = v_ped.empresa_id and user_id = auth.uid() and ativo limit 1;
    insert into public.estoque_movimentacoes
      (empresa_id, item_id, item_nome, pedido_id, tipo, quantidade, saldo_resultante, usuario_id, usuario_nome)
    values
      (v_ped.empresa_id, v_venda.item_id, v_venda.item_nome, p_pedido, 'devolucao_cancelamento',
       v_venda.quantidade, v_novo, auth.uid(), coalesce(v_usuario_nome, 'Sistema'));
  end loop;
end;
$$;
revoke all on function public._estoque_devolver_pedido(uuid) from public, anon, authenticated;

-- Baixa no momento da criação para pedidos confirmados e valida sem reservar os web pendentes.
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

    insert into public.pedido_itens (pedido_id, empresa_id, item_id, nome, preco, quantidade, observacao, ponto_carne)
    values (p_pedido, p_empresa, v_item.id, v_item.nome, v_item.preco, v_qtd,
            nullif(v_el->>'observacao', ''), v_ponto);
    v_sub := v_sub + v_item.preco * v_qtd;
  end loop;

  select aceite_pendente into v_pendente from public.pedidos where id = p_pedido;
  perform public._estoque_processar_pedido(p_pedido, not coalesce(v_pendente, false));
  return v_sub;
end;
$$;
revoke all on function public._adicionar_itens(uuid, uuid, jsonb) from public, anon, authenticated;

create or replace function public._aceitar_pedido_interno(p_id uuid)
returns boolean
language plpgsql security definer set search_path = public
as $$
declare
  v_ped public.pedidos%rowtype;
  v_motivo text;
begin
  select * into v_ped from public.pedidos where id = p_id for update;
  if not found then raise exception 'Pedido não encontrado'; end if;
  if v_ped.origem <> 'web' or v_ped.tipo not in ('entrega', 'retirada') then
    raise exception 'Somente pedidos web de entrega ou retirada podem ser aceitos por esta ação';
  end if;
  if not v_ped.aceite_pendente then return false; end if;

  begin
    perform public._estoque_processar_pedido(p_id, true);
  exception when sqlstate 'PZ001' then
    get stacked diagnostics v_motivo = message_text;
    if v_ped.cupom_id is not null then
      update public.cupons set usos = greatest(usos - 1, 0) where id = v_ped.cupom_id;
      update public.recuperador_envios set convertido_pedido_id = null where convertido_pedido_id = p_id;
    end if;
    update public.pedidos
    set status = 'cancelado', aceite_pendente = false, cancelamento_motivo = v_motivo
    where id = p_id;
    return false;
  end;

  update public.pedidos set status = 'preparo', aceite_pendente = false, aceito_em = now() where id = p_id;
  return true;
end;
$$;
revoke all on function public._aceitar_pedido_interno(uuid) from public, anon, authenticated;

create or replace function public.aceitar_pedido(p_id uuid)
returns boolean
language plpgsql security definer set search_path = public
as $$
declare
  v_empresa uuid;
begin
  select empresa_id into v_empresa from public.pedidos where id = p_id;
  if not found then raise exception 'Pedido não encontrado'; end if;
  if not public.e_membro(v_empresa, '{dono,caixa}') then raise exception 'Sem permissão'; end if;
  return public._aceitar_pedido_interno(p_id);
end;
$$;
revoke all on function public.aceitar_pedido(uuid) from public, anon, authenticated;
grant execute on function public.aceitar_pedido(uuid) to authenticated;

create or replace function public.aceitar_pedidos_expirados()
returns integer
language plpgsql security definer set search_path = public
as $$
declare
  v_ped record;
  v_quantidade integer := 0;
begin
  for v_ped in
    select id from public.pedidos
    where aceite_pendente and origem = 'web' and tipo in ('entrega', 'retirada')
      and created_at <= now() - interval '5 minutes'
    order by created_at, id
  loop
    if public._aceitar_pedido_interno(v_ped.id) then v_quantidade := v_quantidade + 1; end if;
  end loop;
  return v_quantidade;
end;
$$;
revoke all on function public.aceitar_pedidos_expirados() from public, anon, authenticated;

create or replace function public.cancelar_pedido(p_id uuid)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_ped public.pedidos%rowtype;
begin
  select * into v_ped from public.pedidos where id = p_id for update;
  if not found then raise exception 'Pedido não encontrado'; end if;
  if not public.e_membro(v_ped.empresa_id, '{dono,caixa}') then raise exception 'Sem permissão'; end if;
  if v_ped.status = 'cancelado' then return; end if;

  if v_ped.comanda_id is not null then
    update public.comandas set total = greatest(total - v_ped.total, 0)
    where id = v_ped.comanda_id and status = 'aberta';
    if not found then raise exception 'Comanda já fechada'; end if;
  end if;
  perform public._estoque_devolver_pedido(p_id);
  if v_ped.cupom_id is not null then
    update public.cupons set usos = greatest(usos - 1, 0) where id = v_ped.cupom_id;
    update public.recuperador_envios set convertido_pedido_id = null where convertido_pedido_id = p_id;
  end if;
  update public.pedidos set status = 'cancelado', aceite_pendente = false where id = p_id;
end;
$$;
revoke all on function public.cancelar_pedido(uuid) from public, anon, authenticated;
grant execute on function public.cancelar_pedido(uuid) to authenticated;

create or replace function public.recusar_pedido(p_id uuid, p_motivo text default null)
returns boolean
language plpgsql security definer set search_path = public
as $$
declare
  v_ped public.pedidos%rowtype;
begin
  select * into v_ped from public.pedidos where id = p_id for update;
  if not found then raise exception 'Pedido não encontrado'; end if;
  if not public.e_membro(v_ped.empresa_id, '{dono,caixa}') then raise exception 'Sem permissão'; end if;
  if v_ped.origem <> 'web' or v_ped.tipo not in ('entrega', 'retirada') then
    raise exception 'Somente pedidos web de entrega ou retirada podem ser recusados por esta ação';
  end if;
  if not v_ped.aceite_pendente then return false; end if;

  perform public._estoque_devolver_pedido(p_id);
  if v_ped.cupom_id is not null then
    update public.cupons set usos = greatest(usos - 1, 0) where id = v_ped.cupom_id;
    update public.recuperador_envios set convertido_pedido_id = null where convertido_pedido_id = p_id;
  end if;
  update public.pedidos
  set status = 'cancelado', aceite_pendente = false, cancelamento_motivo = nullif(trim(p_motivo), '')
  where id = p_id;
  return true;
end;
$$;
revoke all on function public.recusar_pedido(uuid, text) from public, anon, authenticated;
grant execute on function public.recusar_pedido(uuid, text) to authenticated;

-- ---------- ADICIONAIS (migration 027) ----------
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

-- ---------- FIADO (migration 028) ----------
create index if not exists pedidos_fiado_aberto on pedidos (empresa_id, cliente_id) where fiado and not pago;

-- ---------- FIDELIDADE (migration 029) ----------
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

-- ---------- AVISO DE PONTOS (migration 030) ----------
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

-- ---------- LEMBRETE DE PONTOS (migration 031) ----------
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
