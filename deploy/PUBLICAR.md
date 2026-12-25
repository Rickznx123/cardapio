# Como publicar o Cardápio

Desde 25/12/2026 a produção (`cardapio.ascentstudio.com.br`) roda na VPS (179.236.77.61), não na Vercel.
A Vercel está desativada (projeto mantido, sem tráfego) e não recebe deploy de nenhuma branch.

| Branch | Vai para | Container | Domínio |
|---|---|---|---|
| `deploy-vps-teste` | VPS, teste | `cardapio` (`/opt/cardapio/.env`) | cardapio-teste.ascentstudio.com.br |
| `producao` | VPS, produção | `cardapio-prod` (`/opt/cardapio/.env.producao`) | cardapio.ascentstudio.com.br |
| `main` | nada (histórico) | — | — |

## Publicar uma mudança
1. Commit na `deploy-vps-teste` e `git push origin deploy-vps-teste`.
   O GitHub Actions (`.github/workflows/deploy.yml`) monta a imagem e entrega à VPS. Confira em cardapio-teste.
   Atenção: o teste usa o **mesmo banco e a mesma Evolution** da produção (WhatsApp só nas empresas de `WHATSAPP_EMPRESAS_TESTE`).
2. Passou: `git push origin deploy-vps-teste:producao` (avanço simples, sem merge).
3. Acompanhe em GitHub ▸ Actions ▸ "Deploy VPS". Leva ~2 min.

O workflow só dispara quando muda algo em `cardapio/**` ou no próprio workflow. Mudança só de documentação não publica.
Branch criada num commit que já existe também não dispara: publique um commit novo nela.

## Como o deploy troca o container (sem queda)
`/opt/cardapio/deploy.sh` (cópia de `deploy/vps.sh`) recebe a imagem por SSH, sobe o container novo ao lado do antigo,
espera o healthcheck e só então troca. Se o novo não ficar saudável, o antigo continua no ar e nada muda.
A imagem anterior fica guardada como `cardapio-prod:anterior` (ou `cardapio:anterior` no teste).

## Voltar para a versão anterior (rollback)
Na VPS, como root:
```sh
docker tag cardapio-prod:anterior cardapio-prod:latest
docker save cardapio-prod:latest | gzip | SSH_ORIGINAL_COMMAND=producao /opt/cardapio/deploy.sh
```
Isso faz `anterior` passar a ser a versão ruim (o script guarda o que estava no ar); não rode duas vezes seguidas.
Depois volte a branch `producao` para o commit bom, para o próximo push não republicar o problema.

## Trocar um segredo da produção
- Edite só a linha em `/opt/cardapio/.env.producao` (backup antes) e recrie sem build:
  `docker save cardapio-prod:latest | gzip | SSH_ORIGINAL_COMMAND=producao /opt/cardapio/deploy.sh`
- Nunca cole segredos em chat, commit ou log. Confira por tamanho e pelos 8 primeiros hex do sha256.
- `CRON_SECRET` precisa ser igual ao `?secret=` dos jobs pg_cron **decodificado** (`%2F` → `/`, `+` → espaço).

## Peças na VPS
- Caddy: `/opt/evolution/Caddyfile` (bloco `cardapio.ascentstudio.com.br → cardapio-prod:3000`), compartilhado com
  Ascent Legendas e Evolution: depois de editar, `docker exec evolution-caddy-1 caddy validate --config /etc/caddy/Caddyfile`
  e só então `caddy reload`.
- DNS: registro A `cardapio` → 179.236.77.61, TTL 300 (Hostinger). Após mudar DNS, o resolvedor da VPS segura o valor antigo até o TTL.
- Quem chama a produção pelo domínio: Evolution (webhook do WhatsApp), Supabase pg_cron (recuperador 10 min, rotina 13:00 UTC),
  Supabase Database Webhook (pedidos), Mercado Pago (webhook e `notification_url` do Pix).
