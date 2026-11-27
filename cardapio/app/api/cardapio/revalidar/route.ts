import { NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { tagEmpresa, tagSlug } from "@/lib/cardapio-cache";
import { createClient } from "@/lib/supabase/server";

// Chamado pelo painel/garçom depois de mudar o cardápio (lib/supabase/client.ts). Só descarta o cache das lojas
// de quem chama; a próxima visita refaz a página com os dados novos (expire 0 = nunca serve a versão velha).
export async function POST() {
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
