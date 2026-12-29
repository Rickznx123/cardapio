-- Chave Pix da loja: aparece no checkout (quando o cliente escolhe Pix) e na página do pedido, com botão de copiar.
-- Pública como o resto do cardápio (policy "publico le empresas"). Só o delta; o schema.sql já tem a coluna.
alter table public.empresas add column if not exists pix_chave text
  constraint empresas_pix_chave_tamanho check (char_length(pix_chave) <= 100);
