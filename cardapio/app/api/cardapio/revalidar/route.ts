import { NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { tagEmpresa, tagSlug } from "@/lib/cardapio-cache";
import { createClient } from "@/lib/supabase/server";
import { secretOk } from "@/lib/whatsapp/servidor";

// Dois jeitos de descartar o cache do cardápio público:
// 1. Painel/garçom deste servidor, logado (lib/supabase/client.ts): descarta as lojas de quem chama e a próxima
//    visita refaz a página com os dados novos (expire 0 = nunca serve a versão velha).
// 2. Supabase Database Webhook (?secret= = WHATSAPP_WEBHOOK_SECRET) nas tabelas do cardápio: pega o que muda fora
//    daqui — painel da Vercel (mesmo banco), SQL, estoque baixado por pedido. Marca como velho ("max"): a próxima
//    visita ainda recebe a versão anterior e uma só reconstrução roda em segundo plano, sem fila de visitantes
//    esperando a cada pedido. O preço do pedido sempre vem do banco (RPC).
export async function POST(request: Request) {
  if (new URL(request.url).searchParams.has("secret")) return webhook(request);

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ erro: "Sem sessão" }, { status: 401 });

  const { data, error } = await supabase.from("membros").select("empresa_id, empresas(slug)")
    .eq("user_id", user.id).eq("ativo", true);
  if (error) return NextResponse.json({ erro: error.message }, { status: 500 });

  for (const m of data ?? []) {
    revalidateTag(tagEmpresa(m.empresa_id), { expire: 0 });
    const slug = (m.empresas as unknown as { slug: string } | null)?.slug;
    if (slug) revalidateTag(tagSlug(slug), { expire: 0 }); // slug novo pode ter um "não encontrado" em cache
  }
  return NextResponse.json({ ok: true, lojas: data?.length ?? 0 });
}

type Linha = { id?: unknown; empresa_id?: unknown; slug?: unknown } | null | undefined;

async function webhook(request: Request) {
  if (!secretOk(request)) return NextResponse.json({ erro: "Não autorizado" }, { status: 401 });
  const b = (await request.json().catch(() => null)) as { table?: string; record?: Linha; old_record?: Linha } | null;
  const tags = new Set<string>();
  for (const r of [b?.record, b?.old_record]) {
    const id = b?.table === "empresas" ? r?.id : r?.empresa_id;
    if (typeof id === "string") tags.add(tagEmpresa(id));
    if (b?.table === "empresas" && typeof r?.slug === "string") tags.add(tagSlug(r.slug)); // loja criada / slug trocado
  }
  for (const t of tags) revalidateTag(t, "max");
  return NextResponse.json({ ok: true, tags: tags.size });
}
