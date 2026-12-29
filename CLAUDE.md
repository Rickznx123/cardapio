# Cardápio Digital — contexto do projeto

SaaS multi-tenant de cardápio digital para pequenos restaurantes/lanchonetes no Brasil.
Interface 100% em português (pt-BR), valores em R$.

## Stack
- Next.js (App Router) + TypeScript + Tailwind
- Supabase: Postgres, Auth, Storage (bucket `fotos`), Realtime
- `@supabase/ssr` para auth no server
- Deploy: só VPS desde 25/12/2026 (Docker + Caddy; `.github/workflows/deploy.yml` → `deploy/vps.sh`, instalado em `/opt/cardapio/deploy.sh`).
  Branch `deploy-vps-teste` → teste (`cardapio`), `producao` → produção (`cardapio-prod`); a Vercel está desativada. Passo a passo e rollback: `deploy/PUBLICAR.md`.
  Domínio vem de `NEXT_PUBLIC_SITE_URL` no build (variável do GitHub; vazio = produção, `lib/marca.ts`).
  Fora da produção, conectar/desconectar WhatsApp só para as empresas em `WHATSAPP_EMPRESAS_TESTE` (ids separados por vírgula).
- Banco já definido em `schema.sql` (fonte da verdade — não alterar sem pedir).
  Mudanças posteriores também vão em `migrations/NNN_nome.sql` (só o delta, para bancos já criados).
- App Next fica em `cardapio/` (Next 16: middleware se chama `proxy.ts`; `cacheComponents` ligado,
  então acesso a `params`/`useParams`/cookies precisa estar dentro de `<Suspense>`).

## Regras importantes
- Todo dado é isolado por `empresa_id` via RLS. Nunca usar service role no client.
- **Pedidos só são criados via RPC** (`criar_pedido_publico` → origem `web`, `criar_pedido_mesa` → `garcom`,
  `criar_pedido_balcao` → `balcao`). Preço nunca vem do client. Web e balcão compartilham a validação de
  bairro/taxa/mínimo/troco em `_criar_pedido_externo` (interna, sem grant).
- Pagamento: `forma_pagamento` (obrigatória no web), `troco_para` (só dinheiro, ≥ total), `pago`/`pago_em`.
  Fechar comanda só via RPC `fechar_comanda(p_comanda_id, p_forma_pagamento)` (marca os pedidos da mesa como pagos).
- Mobile-first em tudo (cardápio e app do garçom são usados no celular).
- Fotos: comprimir no client antes do upload (máx ~1200px, webp). Caminho: `{empresa_id}/arquivo.webp`.
- Carrinho (público e garçom) é uma lista de **linhas** com id próprio (`lib/linhas.ts`): o mesmo item pode ter
  várias linhas com observações diferentes. Cada linha vira um elemento de `p_itens`.
- Slug: `^[a-z0-9-]{3,40}$`, sem palavras reservadas (constraint `empresas_slug_valido`; lista espelhada em `lib/slug.ts`).
- Cancelar pedido só via RPC `cancelar_pedido` (desconta da comanda aberta). Update direto para `cancelado` é barrado pela RLS (with check).
- Texto vindo de cliente/garçom no cupom sempre passa por escape (`lib/cupom.ts`).
- Editor do cardápio (`app/painel/cardapio/`) salva sozinho e de forma otimista: atualiza a tela, grava no
  banco e, se falhar, desfaz só os campos alterados + toast de erro. Produto novo é rascunho local até ter nome e preço.
- Destaques: máx. 10 por empresa, garantido no banco (trigger); no cardápio só aparecem os disponíveis de categorias visíveis.
- Caixa: pagamento só com caixa aberto (o painel avisa e oferece abrir). O trigger `pedidos_caixa` liga o pedido ao caixa
  aberto e grava `pago_em` com a hora do servidor; pagamento de caixa já fechado não pode ser desfeito. Abrir, sangria,
  suprimento e fechar só via RPC (`abrir_caixa`, `registrar_movimento`, `fechar_caixa`); o fechamento grava a foto do esperado.
- Relatórios: toda agregação no banco (`relatorio_vendas`, `resumo_caixa`); o client só formata.
- Formas aceitas: `empresas.formas_pagamento` (mín. 1). As RPCs de pedido recusam forma desligada.
- Reordenar (drag-and-drop) só via RPC `reordenar(tabela, ids[])`, numa transação.
- Cupom: `config_impressao` (largura 58/80, vias, via da cozinha sem preços, cabeçalho, rodapé) via `cuponsPedido`.
- Horários (`empresas.horarios`): `{dia: [{abre, fecha}]}`, até 3 turnos, `fecha <= abre` = termina no dia seguinte; lista vazia = fechado.
  Utilitários em `lib/horarios.ts` (fuso `America/Cuiaba`): `abertoAgora` (conta a madrugada do turno de ontem), dia operacional.
  Informativo: não abre/fecha a loja; o bot do WhatsApp responde "ausência" fora do horário.
- Dia operacional: termina às `empresas.virada_dia` (default 05:00). "Hoje" dos Pedidos, Histórico e Relatórios (`p_virada`) usam isso.
- Plano: `empresas.plano_status` (trial/ativo/vencido/cancelado) + `trial_ate` (default now + 3 dias). `empresa_liberada(id)` =
  ativo e (cortesia, plano ativo, trial no prazo ou `pago_ate` + 3 dias de carência): usada no cardápio público, bot, login do garçom, `listar_garcons` e no trigger
  `pedidos_empresa_liberada` (barra qualquer pedido novo). Painel: faixa do trial + "Assinar"; vencido = tela de bloqueio com os botões de pagamento.
- Assinatura (Mercado Pago, `lib/mercadopago.ts` + `lib/assinatura.ts`): cartão = preapproval mensal (`mp_preapproval_id`, cobranças chegam
  como `subscription_authorized_payment`, +1 mês); Pix = payment avulso `external_reference = pix:{empresa_id}` (+30 dias). Tudo passa
  pela RPC `registrar_pagamento_mp` (idempotente por `mp_id`, só service role). Cancelar = `plano_status 'cancelado'`, acesso até `pago_ate`.
  Estorno/chargeback (`estornado`) de pagamento aprovado tira os dias que ele deu.
  E-mails (Resend) idempotentes por chave em `emails_enviados`. Env server only: `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`, `RESEND_API_KEY`.
- Empresa inativa: cardápio mostra "indisponível" (checagem server com service role) e o painel bloqueia com aviso.
- Cache do cardápio público (`/[slug]`, `lib/cardapio-cache.ts`): página estática (ISR) por loja, etiquetas `cardapio:{empresa_id}`
  e `cardapio:slug:{slug}`, `cacheLife` revalidate 60 s / expire 10 min. O client do navegador (`lib/supabase/client.ts`) chama
  `POST /api/cardapio/revalidar` (só membro, descarta as lojas dele) depois de escrever em itens/categorias/empresas/bairros/cupons/estoque
  ou RPCs de ordem/estoque; superadmin e cadastro também descartam. O cardápio confere horário e disponibilidade ao vivo ao abrir.
  Painel, garçom, pedido e APIs não usam esse cache. Teste: `npm run test:e2e` (contra um servidor, empresa de teste `teste-grande`).
  Mudança feita fora deste servidor (painel da Vercel, SQL): `POST /api/cardapio/revalidar?secret=WHATSAPP_WEBHOOK_SECRET` aceita o
  payload de um Supabase Database Webhook e marca a loja como velha (`"max"`, reconstrói em segundo plano); sem o webhook, vale o TTL de 60 s.
- Páginas públicas do cliente (`/[slug]`, pedido) usam `lib/supabase/publico.ts` (só PostgREST, anon), não o supabase-js inteiro.
  Checkout carrega sob demanda (`next/dynamic`).
- Imagem Docker: `servidor.js` é a entrada; serve `/_next/static` da memória já comprimido no build (brotli 11/gzip 9) e passa o resto ao `server.js` do Next.
- Status `saiu` (saiu para entrega) só em pedidos de entrega, entre `pronto` e `entregue`.
- Pagar sem caixa aberto é barrado no banco (trigger `pedidos_caixa`), inclusive via `fechar_comanda`.

## Áreas / rotas
| Rota | Quem usa | O quê |
|---|---|---|
| `/` | visitante | landing de vendas (`app/(site)/`, server component): hero, como funciona, recursos, plano, FAQ. Marca/WhatsApp de vendas em `lib/marca.ts`, preço em `lib/planos.ts`. `robots.ts` e `sitemap.ts` (lojas ativas) |
| `/cadastro` + `/api/cadastro` | visitante | cadastro self-service: empresa em teste grátis + dono, Turnstile (`TURNSTILE_SITE_KEY`/`TURNSTILE_SECRET_KEY`; sem chave só passa fora de produção), máx. 5/h por IP (`cadastro_tentativas`), já loga e vai para `/painel/comecar` |
| `/painel/comecar` | dono | wizard de primeiros passos (marca, 3 itens, entrega, QR). Painel mostra checklist "Complete sua loja x/5" até completar |
| `/[slug]` | cliente | cardápio (em cache por loja): capa, informações, busca, último pedido (repetir), carrinho, checkout com pagamento/troco |
| `POST /api/cardapio/revalidar` | equipe | descarta o cache do cardápio das lojas de quem chama (o client do navegador chama sozinho após mudanças) |
| `/[slug]/pedido/[id]` | cliente | confirmação via RPC `ver_pedido_publico` (status atualiza a cada 20s) + botão WhatsApp |
| `/login` | dono/caixa | login por e-mail/senha → `/painel`; "Esqueci minha senha" (`resetPasswordForEmail`) |
| `/redefinir-senha` | dono/caixa | destino do link de redefinição: troca o `?code=` por sessão e grava a nova senha |
| `/superadmin` + `/api/superadmin` | plataforma | só e-mails de `SUPERADMIN_EMAILS` (checado no server): lista empresas (RPC `superadmin_empresas`, service role), cria empresa + dono, ativa/desativa. Sem "entrar como" |
| `/termos`, `/privacidade` | todos | textos legais (dados da operadora em `app/(legal)/dados.tsx`); links no rodapé do cardápio e no checkout |
| `/painel` | dono/caixa | painel unificado (substitui `/admin` e `/balcao`); seção na URL `?secao=`. Sidebar com grupos: Pedidos · Vendas ▸ (Histórico de pedidos, Caixas, Relatórios) · Cardápio (editor "editar no lugar", @dnd-kit) · Mesas · Entrega · Clientes (inclui Recuperador) · Cupons · Configurações ▸ (Gerais, Métodos de pagamento, Info do negócio, Equipe e funções, Impressoras e tickets). Caixa vê Pedidos e Vendas. Rodapé: loja aberta/fechada (dono e caixa, RPC `alternar_loja`), ver cardápio, QR Code |
| `PATCH /api/garcom` | dono | troca PIN do garçom / senha do caixa |
| `/admin`, `/balcao`, `/balcao/configurar`, `/painel/impressao` | — | redirects (next.config) para `/painel` e `/painel?secao=impressao` |
| `/[slug]/garcom` | garçom | PWA: login nome+PIN; grade de mesas → comanda → adicionar itens (obs. por item) → enviar |
| `/[slug]/garcom/manifest` | — | manifest do PWA por empresa (`start_url` = `/[slug]/garcom`) |
| `POST /api/garcom` | dono | cadastra garçom (nome + PIN) ou caixa (nome + e-mail + senha) |
| `POST /api/garcom/login` | garçom | `{membro_id, pin}` → login no server, grava cookies de sessão |
| `/api/whatsapp/conexao` | dono | POST conecta (cria instância Evolution + seeds), GET status/QR, DELETE desconecta |
| `POST /api/whatsapp/teste` | dono | envia mensagem de teste |
| `POST /api/whatsapp/webhook?secret=` | Evolution | mensagens recebidas → chatbot (menu 1–4, ausência, IA OpenAI) |
| `POST /api/whatsapp/pedido?secret=` | Supabase DB Webhook | insert/update em `pedidos` → aviso de status ao cliente (só web/balcão) |
| `POST /api/mercadopago/webhook` | Mercado Pago | valida x-signature (HMAC), busca o recurso na API e processa antes de responder (erro = 500, o MP reenvia) |
| `/api/assinatura/{cartao,pix,cancelar}`, `GET /api/assinatura/pix/[id]/status` | dono | assinar no cartão (link do checkout), gerar Pix 30 dias, cancelar, status do Pix (consulta o MP se pendente) |
| `POST /api/assinatura/rotina?secret=` | Supabase pg_cron/pg_net | diário 09:00 Cuiabá (`0 13 * * *` UTC): reconcilia com o MP (pendentes/aprovados de 35 dias, cobranças e status das assinaturas), vence após `pago_ate` + 3 dias, lembretes de Pix e de fim do teste |
| `POST /api/recuperador/processar?secret=` | Supabase pg_cron/pg_net | processa até 3 ofertas por empresa conectada; autentica com `CRON_SECRET` |

## Login do garçom
Dono cadastra o garçom: cria usuário no Supabase Auth com e-mail gerado
(`{nome}.{slug}@GARCOM_EMAIL_DOMAIN`, constante em `lib/garcom.ts`) e senha = PIN de 6 dígitos.
Criação via Route Handler com service role (server only), validando que quem chama é dono.
Em `/[slug]/garcom` a lista de nomes vem da RPC `listar_garcons(p_slug)` (só id e nome).
O garçom escolhe o nome e digita o PIN; `/api/garcom/login` busca o e-mail com o admin client e faz
`signInWithPassword` no server. O e-mail nunca vai para o client. Caixa usa e-mail/senha normal no `/login`.

## Impressão
- Cupom em HTML com `@page { size: 80mm auto; margin: 0 }`, Arial 900 com traço, tudo #000, separadores 3px sólidos (contraste para térmica; `lib/cupom.ts`: `cupomPedido`, `preConta`, `cupomFechamento`).
- `/painel` (seção Pedidos, sempre montada mesmo em outras seções) escuta `pedidos` no Realtime filtrado por `empresa_id`. No evento, busca pedido + itens pelo id
  (o payload do INSERT vem com total 0 e sem itens). Se o canal cair, reconecta em 3s e refaz o fetch completo.
- Antes de imprimir, "reivindica": `update pedidos set impresso_em = now() where id = X and impresso_em is null`;
  só imprime se voltou linha (evita duplicar com duas abas). Toggle "impressão automática" no localStorage.
- Impressão em iframe oculto (`lib/impressao.ts`, sandbox sem scripts), uma por vez.
- O cupom traz forma de pagamento, troco ("levar de troco") e PAGO em destaque (não pago: só a forma, sem aviso).
- Produção: Chrome com `--kiosk-printing` (ver Configurações ▸ Impressoras e tickets). Em dev, testar com "Salvar como PDF".
- Celular: "Onde imprimir neste aparelho" (localStorage `impressao:modo`): `bluetooth` = Web Bluetooth direto (Chrome Android, térmica BLE,
  `lib/bluetooth.ts`, mantém a tela ligada) ou `rawbt` = intent para o app RawBT (Bluetooth comum; sem toque do usuário o Chrome pode barrar).
  Nos dois o HTML do cupom vira ESC/POS em `lib/escpos.ts` (sem acentos; 32/48 colunas). Todo `imprimir(html)` segue o modo.

## Plano de build
- **Dia 1:** setup, auth, layout, admin completo (CRUDs + upload de fotos)
- **Dia 2:** cardápio público + checkout com bairros; app do garçom (PWA)
- **Dia 3:** painel do balcão realtime, cupom + impressão, testes ponta a ponta, deploy

## WhatsApp (chatbot)
- Evolution API na VPS, uma instância por empresa (`cardapio-{empresa_id}`), código em `lib/whatsapp/`.
  Env server only: `EVOLUTION_API_URL`, `EVOLUTION_API_KEY`, `WHATSAPP_WEBHOOK_SECRET`, `OPENAI_API_KEY`.
- Textos padrão e variáveis em `lib/whatsapp/mensagens.ts` (seed ao conectar, "restaurar padrão" no painel).
  Regra de resposta em `lib/whatsapp/decidir.ts` (teste: `npm test`).
- Webhooks respondem 200 e processam no `after()`. Idempotência em `whatsapp_eventos` (`msg:`/`bot:`/`pedido:`).
- Mensagem `fromMe` que não foi o bot = atendente respondeu → pausa o bot com o contato (reação não conta).
  Pausado, ainda sai a primeira boas-vindas em 12 h, com a loja aberta, e todos os avisos de status do pedido; o aviso de pontos não sai.
- `SAIR`/`PARAR` recebido no webhook marca `clientes.optout_ofertas` e confirma a remoção.
- O recuperador requer `CRON_SECRET` no server e um job pg_cron/pg_net no Supabase (10 min; janela padrão 10:00–20:00 `America/Cuiaba`).

## Migrations (rodar em ordem no SQL Editor, em bancos já criados)
- `002_garcom.sql`: RPC `listar_garcons`
- `003_dia3.sql`: constraint de slug, RPCs `ver_pedido_publico` e `cancelar_pedido`
- `004_seguranca.sql`: policy de update em `pedidos` bloqueia `cancelado`; `ver_pedido_publico(p_slug, p_id)`
- `005_painel.sql`: enums `forma_pagamento`/`origem_pedido`; colunas de pagamento/origem em `pedidos`;
  `capa_url`/`descricao`/`horario_texto` em `empresas`; slug `painel` reservado; `criar_pedido_publico` com
  pagamento; `criar_pedido_balcao`; `fechar_comanda`; `ver_pedido_publico` devolve pagamento
- `006_destaques.sql`: `itens.destaque` + trigger `itens_limite_destaques` (máx. 10 por empresa)
- `007_vendas_config.sql`: `caixas`, `caixa_movimentos`, `pedidos.caixa_id` + trigger `pedidos_caixa`; RPCs `abrir_caixa`,
  `registrar_movimento`, `fechar_caixa`, `resumo_caixa`, `relatorio_vendas`, `alternar_loja`, `reordenar`; em `empresas`:
  `formas_pagamento`, tempos, `horarios`, `config_impressao`; forma aceita checada em `_criar_pedido_externo`
- `008_whatsapp.sql`: status `saiu`; trigger `pedidos_caixa` exige caixa aberto; `whatsapp_conexoes`, `bot_mensagens`,
  `bot_config`, `bot_conversas`, `whatsapp_eventos` (RLS: dono lê/edita conexão, mensagens e config; resto só service role)
- `009_horarios.sql`: converte `horarios` para lista de turnos por dia; `empresas.virada_dia`; `relatorio_vendas` ganha `p_virada`
- `010_superadmin.sql`: slugs `superadmin`, `termos`, `privacidade`, `redefinir-senha` reservados; RPC `superadmin_empresas` (só service role)
- `011_trial.sql`: `plano_status`/`trial_ate`/`origem_cadastro` (existentes viram `ativo`); `empresa_liberada`; trigger
  `pedidos_empresa_liberada`; `listar_garcons` usa liberada; slugs `cadastro`/`opengraph-image` reservados; `cadastro_tentativas`;
  `superadmin_empresas` devolve plano
- `012_clientes.sql`: clientes e backfill; cupons e desconto em pedidos/RPCs/relatórios; configuração, envios e métricas do recuperador.
  Ativar `pg_cron` e `pg_net` e agendar `POST /api/recuperador/processar?secret=CRON_SECRET` a cada 10 min; criar `CRON_SECRET` no Vercel.
- `013_trial_3_dias.sql`: altera o default futuro de `empresas.trial_ate` para 3 dias; não altera empresas existentes.
- `019_mercado_pago_assinatura.sql`: `pago_ate`/`forma_assinatura`/`mp_preapproval_id`/`cortesia` em `empresas` (quem era `ativo` vira cortesia);
  `pagamentos`, `emails_enviados`, `registrar_pagamento_mp`; `empresa_liberada` com cortesia e carência; `superadmin_empresas` devolve assinatura.
  Agendar `POST /api/assinatura/rotina?secret=CRON_SECRET` às `0 13 * * *` (SQL no fim da migration).
- `020_assinatura_estorno.sql`: status `estornado` em `pagamentos`; `registrar_pagamento_mp` devolve os dias no estorno.
- `021_fechar_comanda_finaliza.sql`: `fechar_comanda` também passa os pedidos da mesa para `entregue`; limpa os já presos em mesas fechadas.
- `022_imprimir_opcional.sql`: `criar_pedido_mesa` ganha `p_imprimir` (default true); `false` grava `impresso_em` e o painel não imprime.
  O app do garçom pergunta "Imprimir este pedido?" ao enviar.
- `023_avisos_pronto_entregue.sql`: tipos `pedido_pronto_entrega` e `pedido_entregue` em `bot_mensagens` (texto padrão para lojas já conectadas).
- `024_saudacao_3h.sql`: `bot_config.intervalo_saudacao_horas` passa a 3 (default e lojas atuais). Os tempos do bot não aparecem mais no painel, só pelo banco.
- `025_recuperador_7_dias.sql`: `recuperador_config.dias_sem_comprar` passa a 7. No painel o recuperador só liga/desliga, oferta e mensagem; prazos, limite e janela só pelo banco.
- `026_numero_por_dia.sql`: nº do pedido volta a 1 a cada dia de trabalho (`empresas.ultimo_pedido_dia` + trigger `empresas_numero_diario`); sai a unique `(empresa_id, numero)`.
- `027_adicionais.sql`: `grupos_adicionais`/`adicionais` (pagos, opcionais, sem limite), `itens.grupo_adicional_id`, `pedido_itens.adicionais` (retrato `[{nome, preco}]`);
  `_adicionar_itens` valida `adicionais: [id]` de cada linha e soma o preço em `pedido_itens.preco`. Painel: Cardápio ▸ Adicionais + "Adicionais" no Editar produto.
- `028_fiado.sql`: `pedidos.fiado` (na conta do cliente). Pagar ▸ "Pôr no fiado" (precisa de telefone); Vendas ▸ Fiado agrupa por cliente e
  "Receber" quita a conta toda num update (trigger `pedidos_caixa`: caixa aberto, entra no caixa do dia do recebimento).
- `029_fidelidade.sql`: programa de pontos. `empresas.fidelidade_*` (ativa, pontos por R$, pontos por troca, R$ da troca), `clientes.pontos`,
  `pedidos.pontos_usados/desconto_pontos/pontos_ganhos` (`desconto` segue sendo o total: cupom + pontos). Ganha (trigger) quando o pedido
  web/balcão com cliente fica entregue ou pago (sem a taxa de entrega); cancelar devolve os usados e tira os ganhos. Resgate só no cardápio
  (`criar_pedido_publico(..., p_usar_pontos)` → `_resgatar_pontos`, blocos inteiros). Checkout lê `fidelidade_cliente`. Equipe não altera as
  colunas de pontos por update direto (trigger). Painel: Clientes ▸ Fidelidade.
- `030_aviso_pontos.sql`: tipo `pontos_disponiveis` em `bot_mensagens`. O webhook de pedidos avisa no WhatsApp quando os pontos de um pedido
  completam mais uma troca (`completouTroca`, idempotente por `pontos:{pedido}`). O cardápio mostra o saldo num selo (telefone guardado no aparelho após o pedido).
- `031_lembrete_pontos.sql`: `clientes.ultimo_lembrete_pontos` + `lembrete_pontos_reservar`. A rotina do recuperador também lembra quem tem pontos
  para trocar e está 7 dias sem pedir (texto `pontos_disponiveis` + SAIR; 1 por loja por rodada, 10h–20h, 15 dias por cliente, 20/dia).
- `032_telefone_nono_digito.sql`: `normalizar_telefone` põe o 9 nos celulares digitados sem ele (cupom exclusivo e pontos não achavam o cliente);
  junta os cadastros duplicados com/sem o 9 (pedidos, cupons, envios e pontos) e corrige os telefones antigos.
- `033_cupom_vale_o_dia.sql`: cupom do recuperador vale até 23:59:59 (`America/Cuiaba`) do dia SEGUINTE ao que a mensagem mostra (1 dia de folga sem avisar;
  a rota anuncia validade − 1 dia), não mais até a hora do envio; estende os já enviados e não usados (inclusive os vencidos ontem e hoje). Rodar uma vez só.
- `034_pix_chave.sql`: `empresas.pix_chave` (Configurações ▸ Métodos de pagamento). Com Pix escolhido, o checkout e a página do pedido (não pago) mostram a chave com "Copiar".
  Rodar ANTES de publicar o código (o cardápio passa a ler a coluna).
