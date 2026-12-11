-- Número do pedido volta a 1 a cada dia de trabalho (vira às empresas.virada_dia, fuso America/Cuiaba).
-- As RPCs continuam fazendo "ultimo_pedido = ultimo_pedido + 1 ... returning": o trigger troca o +1 por 1 quando o dia virou.
alter table empresas add column if not exists ultimo_pedido_dia date;
-- Hoje continua a sequência atual; zera a partir do próximo dia de trabalho.
update empresas set ultimo_pedido_dia = ((now() at time zone 'America/Cuiaba') - virada_dia)::date;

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

drop trigger if exists empresas_numero_diario on empresas;
create trigger empresas_numero_diario before update of ultimo_pedido on empresas
  for each row execute function empresas_numero_diario();

-- O número só é único dentro do dia: sai a unique, fica um índice para a busca por número.
alter table pedidos drop constraint if exists pedidos_empresa_id_numero_key;
create index if not exists pedidos_empresa_numero on pedidos (empresa_id, numero);
