import { createBrowserClient } from "@supabase/ssr";
import { mudaCardapio } from "@/lib/cardapio-cache";

let aviso: ReturnType<typeof setTimeout> | undefined;

// Depois de uma escrita que muda o cardápio público, pede ao servidor para descartar o cache da loja
// (agrupa rajadas do editor em uma chamada). Visitante anônimo nunca faz essas escritas.
const fetchComAviso: typeof fetch = async (entrada, init) => {
  const resposta = await fetch(entrada, init);
  const url = typeof entrada === "string" ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
  const metodo = init?.method ?? (entrada instanceof Request ? entrada.method : "GET");
  if (resposta.ok && mudaCardapio(metodo, url)) {
    clearTimeout(aviso);
    aviso = setTimeout(() => void fetch("/api/cardapio/revalidar", { method: "POST", keepalive: true }).catch(() => {}), 400);
  }
  return resposta;
};

export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { global: { fetch: fetchComAviso } },
  );
}
