#!/bin/sh
# Roda na VPS (/opt/cardapio/deploy.sh). A chave de deploy do GitHub só pode executar este script.
# Recebe a imagem Docker (gzip) pelo stdin e troca o container sem derrubar o antigo antes da hora.
# Só mexe nos containers "cardapio"/"cardapio-novo" e nas imagens cardapio:* (label app=cardapio):
# Evolution, Caddy e outros apps da VPS não são tocados (o Caddy só é ligado à rede, se ainda não estiver).
set -eu
NOME=cardapio
NOVO=cardapio-novo
REDE=cardapio_proxy

subir() { # $1 = nome do container, $2 = imagem
  docker run -d --name "$1" --restart unless-stopped --network "$REDE" \
    --cpus 0.5 --memory 512m --env-file /opt/cardapio/.env "$2" >/dev/null
}

saudavel() { # até 90s; o HEALTHCHECK do Dockerfile testa /robots.txt a cada 30s
  for _ in $(seq 1 45); do
    case "$(docker inspect -f '{{.State.Health.Status}}' "$1" 2>/dev/null || echo sumiu)" in
      healthy) return 0 ;;
      unhealthy|sumiu) return 1 ;;
    esac
    sleep 2
  done
  return 1
}

voltar() { # rollback: o container antigo segue no ar e cardapio:latest volta a ser a imagem dele
  echo "deploy falhou: $1"
  docker logs --tail 50 "$NOVO" 2>/dev/null || true
  docker rm -f "$NOVO" >/dev/null 2>&1 || true
  docker tag cardapio:anterior cardapio:latest 2>/dev/null || true
  if ! docker inspect "$NOME" >/dev/null 2>&1 && docker image inspect cardapio:anterior >/dev/null 2>&1; then
    subir "$NOME" cardapio:anterior && echo "versão anterior restaurada"
  fi
  exit 1
}

# 1. Guarda a imagem que está no ar (é ela que volta no rollback).
if docker inspect "$NOME" >/dev/null 2>&1; then
  docker tag "$(docker inspect -f '{{.Image}}' "$NOME")" cardapio:anterior
fi

# 2. Carrega a imagem nova (passa a ser cardapio:latest).
gunzip | docker load
docker network connect "$REDE" evolution-caddy-1 2>/dev/null || true # se o Caddy foi recriado pelo compose

# 3. Sobe a nova ao lado da antiga e espera ficar saudável.
docker rm -f "$NOVO" >/dev/null 2>&1 || true # sobra de um deploy interrompido
subir "$NOVO" cardapio:latest || voltar "não foi possível iniciar o container novo"
saudavel "$NOVO" || voltar "o container novo não ficou saudável; o antigo continua no ar"

# 4. Troca: só agora o antigo sai. O Caddy acha o novo pelo nome "cardapio" (DNS do Docker).
docker rm -f "$NOME" >/dev/null 2>&1 || true
docker rename "$NOVO" "$NOME" || voltar "não foi possível renomear o container novo"

# 5. Limpa só imagens do cardápio sem tag (ficam cardapio:latest e cardapio:anterior).
docker image prune -f --filter label=app=cardapio >/dev/null
echo "cardapio no ar"
