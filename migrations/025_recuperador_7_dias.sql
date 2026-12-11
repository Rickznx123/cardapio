-- Recuperador: oferta para quem está há 7 dias sem comprar (lojas atuais e novas). Prazos e limites só pelo banco.
alter table recuperador_config alter column dias_sem_comprar set default 7;
update recuperador_config set dias_sem_comprar = 7;
