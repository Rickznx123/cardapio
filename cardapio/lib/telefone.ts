// (66) 99999-9999 enquanto digita.
export function mascaraTelefone(v: string) {
  // O preenchimento automático do celular traz +55: sem tirar, o corte em 11 comeria o fim do número.
  const d = v.replace(/\D/g, "").replace(/^55(?=\d{10})/, "").slice(0, 11);
  if (d.length <= 2) return d && `(${d}`;
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

// Número do WhatsApp a partir do telefone digitado pelo cliente (acrescenta 55 se vier só DDD + número).
export function numeroWhats(telefone: string | null) {
  const d = (telefone ?? "").replace(/\D/g, "");
  if (d.length < 10) return null;
  return d.length <= 11 ? `55${d}` : d;
}

export function linkWhatsApp(telefone: string | null) {
  const n = numeroWhats(telefone);
  return n && `https://wa.me/${n}`;
}

// O WhatsApp identifica alguns celulares sem o 9 depois do DDD: as duas formas do mesmo número (só dígitos, com 55).
export function variantesWhats(numero: string) {
  const d = numero.replace(/\D/g, "");
  if (/^55\d{2}9\d{8}$/.test(d)) return [d, d.slice(0, 4) + d.slice(5)];
  if (/^55\d{2}\d{8}$/.test(d)) return [d, `${d.slice(0, 4)}9${d.slice(4)}`];
  return [d];
}
