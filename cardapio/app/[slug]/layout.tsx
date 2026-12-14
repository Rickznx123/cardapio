import type { Metadata } from "next";
import { cacheLife } from "next/cache";
import { createPublicClient } from "@/lib/supabase/server";

// Prévia do link (WhatsApp, redes) e título da aba com o nome e a logo da loja, não da plataforma.
export async function generateMetadata({ params }: LayoutProps<"/[slug]">): Promise<Metadata> {
  return previa((await params).slug);
}

async function previa(slug: string): Promise<Metadata> {
  "use cache";
  cacheLife("minutes");
  if (!/^[a-z0-9-]{3,40}$/.test(slug)) return {};
  const { data: loja } = await createPublicClient().from("empresas")
    .select("nome, descricao, logo_url, capa_url").eq("slug", slug).eq("ativo", true).maybeSingle();
  if (!loja) return {};
  const title = loja.nome;
  const description = loja.descricao?.trim() || "Veja o cardápio e faça seu pedido online.";
  const foto = loja.logo_url ?? loja.capa_url;
  // As fotos são WebP, que nem toda prévia lê: o otimizador do Next entrega JPEG a quem não pede WebP.
  const images = foto ? [`/_next/image?url=${encodeURIComponent(foto)}&w=640&q=75`] : undefined;
  return {
    title, description,
    openGraph: { title, description, images, siteName: title, type: "website", locale: "pt_BR" },
    ...(loja.logo_url && { icons: { icon: loja.logo_url } }),
  };
}

export default function Layout({ children }: LayoutProps<"/[slug]">) {
  return children;
}
