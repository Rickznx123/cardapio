import { PostgrestClient } from "@supabase/postgrest-js";

const KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

// Páginas públicas do cliente (cardápio, pedido): só PostgREST como anon. O supabase-js inteiro
// (auth, realtime, storage) pesava ~70 KB gzip no primeiro acesso e essas páginas não usam nada disso.
export function createPublicoClient() {
  return new PostgrestClient(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1`, {
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}` },
  });
}
