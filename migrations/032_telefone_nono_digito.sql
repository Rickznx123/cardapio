-- Celular digitado com e sem o 9 depois do DDD virava dois clientes: cupom exclusivo recusado e pontos divididos.
-- Agora o telefone do cliente é sempre gravado e comparado com o 9. Fixos (começam com 2 a 5) não mudam.
begin;
lock table pedidos, clientes in share row exclusive mode;

create or replace function public.normalizar_telefone(p text)
returns text
language sql immutable set search_path = public
as $$
  select regexp_replace(case when length(d) between 10 and 11 then '55' || d when length(d) >= 12 then d end,
                        '^(55\d{2})([6-9]\d{7})$', '\19\2')
  from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) x;
$$;

-- Duplicados: o cadastro sem o 9 (velho) passa tudo para o cadastro com o 9 (novo) e sai.
create temp table juntar on commit drop as
select v.id as velho, n.id as novo
from clientes v join clientes n on n.empresa_id = v.empresa_id and n.telefone = normalizar_telefone(v.telefone)
where v.id <> n.id;

-- Sem triggers: mudar só o dono do pedido não pode dar pontos de novo, mexer no caixa nem mandar WhatsApp.
alter table pedidos disable trigger user;
update pedidos p set cliente_id = j.novo from juntar j where p.cliente_id = j.velho;
alter table pedidos enable trigger user;
update cupons c set cliente_id = j.novo from juntar j where c.cliente_id = j.velho;
update recuperador_envios r set cliente_id = j.novo from juntar j where r.cliente_id = j.velho;

update clientes n set
  pontos                 = n.pontos + v.pontos,
  optout_ofertas         = n.optout_ofertas or v.optout_ofertas,
  ultimo_recuperador_em  = greatest(n.ultimo_recuperador_em, v.ultimo_recuperador_em),
  ultimo_lembrete_pontos = greatest(n.ultimo_lembrete_pontos, v.ultimo_lembrete_pontos),
  nome                   = coalesce(n.nome, v.nome),
  endereco               = coalesce(n.endereco, v.endereco),
  bairro_id              = coalesce(n.bairro_id, v.bairro_id)
from juntar j join clientes v on v.id = j.velho
where n.id = j.novo;

delete from clientes where id in (select velho from juntar);
select _recalcular_cliente(novo) from juntar;

update clientes set telefone = normalizar_telefone(telefone) where telefone <> normalizar_telefone(telefone);
commit;
