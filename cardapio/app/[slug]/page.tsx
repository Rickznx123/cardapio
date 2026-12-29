import { Suspense } from "react";
import { notFound } from "next/navigation";
import { cacheLife, cacheTag } from "next/cache";
import { tagEmpresa, tagSlug } from "@/lib/cardapio-cache";
import { createAdminClient, createPublicClient } from "@/lib/supabase/server";
import { lerStatusLoja } from "@/lib/status-loja";
import type { AdicionalPublico, BairroPublico, CategoriaPublica, EmpresaPublica, ItemPublico } from "@/lib/tipos";
import { Cardapio, type CupomCardapio } from "./cardapio";

// Uma amostra é obrigatória com cacheComponents; slug inválido não consulta o banco (vira 404 no build).
// As lojas reais são geradas na primeira visita e ficam em cache (ISR) até mudar algo ou vencer.
export function generateStaticParams() {
  return [{ slug: "__amostra" }];
}

export default function Page({ params }: PageProps<"/[slug]">) {
  return (
    <Suspense fallback={<Esqueleto />}>
      <Conteudo params={params} />
    </Suspense>
  );
}

async function Conteudo({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!/^[a-z0-9-]{3,40}$/.test(slug)) notFound();
  const dados = await carregarCardapio(slug);
  if (dados.tipo === "inexistente") notFound();
  if (dados.tipo === "indisponivel") return <Indisponivel nome={dados.nome} />;
  return <Cardapio {...dados.props} />;
}

const EMPRESA = "id, nome, slug, logo_url, cor_primaria, whatsapp, endereco, capa_url, descricao, horario_texto, aceita_entrega, aceita_retirada, formas_pagamento, pix_chave, tempo_entrega_min, tempo_entrega_max, tempo_retirada, horarios";
const ITEM = "id, categoria_id, nome, descricao, preco, foto_url, disponivel, destaque, ponto_carne_ativo, ponto_carne_opcoes, ponto_carne_obrigatorio, grupo_adicional_id";

// Tudo o que a página mostra, em cache por slug (só dados públicos, que o anon já lê pela RLS).
// 4 consultas em 2 idas ao banco (antes: 7) e só quando o cache vence ou é descartado.
async function carregarCardapio(slug: string) {
  "use cache";
  // expire >= 5 min mantém a página estática; revalidate 60 s cobre o que muda sem passar pelo painel.
  cacheLife({ stale: 60, revalidate: 60, expire: 600 });
  cacheTag(tagSlug(slug));
  const supabase = createPublicClient();

  const [empresaResposta, cupons] = await Promise.all([
    supabase.from("empresas")
      .select(`${EMPRESA}, categorias(id, nome), itens(${ITEM}), bairros(id, nome, taxa, pedido_minimo), adicionais(id, grupo_id, nome, preco)`)
      .eq("slug", slug).eq("ativo", true)
      .eq("categorias.ativo", true).order("ordem", { referencedTable: "categorias" })
      .order("ordem", { referencedTable: "itens" })
      .eq("bairros.ativo", true).order("nome", { referencedTable: "bairros" })
      .eq("adicionais.disponivel", true).order("ordem", { referencedTable: "adicionais" })
      .maybeSingle(),
    supabase.rpc("cupons_publicos_cardapio", { p_slug: slug }),
  ]);
  if (empresaResposta.error) throw new Error("Não foi possível carregar o cardápio.", { cause: empresaResposta.error });
  if (!empresaResposta.data) {
    // Anon não lê empresa inativa (RLS): confere no server se existe para mostrar "indisponível" em vez de 404.
    const { data: inativa } = await createAdminClient().from("empresas").select("id, nome").eq("slug", slug).maybeSingle();
    if (!inativa) return { tipo: "inexistente" as const };
    cacheTag(tagEmpresa(inativa.id));
    return { tipo: "indisponivel" as const, nome: inativa.nome as string };
  }
  const { categorias, itens, bairros, adicionais, ...empresa } = empresaResposta.data as unknown as EmpresaPublica & {
    categorias: CategoriaPublica[]; itens: ItemPublico[]; bairros: BairroPublico[]; adicionais: AdicionalPublico[];
  };
  cacheTag(tagEmpresa(empresa.id));

  const [{ data: liberada }, statusResposta] = await Promise.all([
    supabase.rpc("empresa_liberada", { p_empresa: empresa.id }),
    supabase.rpc("status_loja", { p_empresa_id: empresa.id }),
  ]);
  if (!liberada) return { tipo: "indisponivel" as const, nome: empresa.nome }; // teste grátis vencido / plano encerrado
  if (statusResposta.error) throw new Error("Não foi possível consultar o horário de funcionamento.", { cause: statusResposta.error });
  if (cupons.error) throw new Error("Não foi possível carregar as ofertas do cardápio.", { cause: cupons.error });

  return {
    tipo: "ok" as const,
    props: {
      empresa, statusInicial: lerStatusLoja(statusResposta.data), categorias, itens, bairros, adicionais,
      cupons: (cupons.data ?? []) as CupomCardapio[],
    },
  };
}

function Indisponivel({ nome }: { nome: string }) {
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-2 bg-neutral-50 p-6 text-center text-neutral-900">
      <h1 className="text-2xl font-bold">{nome}</h1>
      <p className="text-neutral-600">Este cardápio está indisponível no momento.</p>
    </main>
  );
}

function Esqueleto() {
  return (
    <div className="mx-auto w-full max-w-2xl animate-pulse bg-white" aria-label="Carregando cardápio">
      <div className="h-28 bg-neutral-200" />
      <div className="space-y-3 p-4">
        <div className="-mt-12 size-20 rounded-full bg-neutral-300 ring-4 ring-white" />
        <div className="h-7 w-2/3 rounded bg-neutral-200" />
        {[0, 1, 2, 3].map((n) => <div key={n} className="h-24 rounded-2xl bg-neutral-100" />)}
      </div>
    </div>
  );
}
