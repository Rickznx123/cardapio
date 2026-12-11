-- Boas-vindas no máximo a cada 3 h por cliente (lojas atuais e novas).
alter table bot_config alter column intervalo_saudacao_horas set default 3;
update bot_config set intervalo_saudacao_horas = 3;
