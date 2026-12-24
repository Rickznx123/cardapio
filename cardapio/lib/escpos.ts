// Converte o HTML dos cupons (lib/cupom.ts) em ESC/POS, a linguagem das térmicas Bluetooth/USB.
// Lê só o vocabulário que cupom.ts gera: h1, p(.c .g .t .total), hr, div.l (2 spans), div.obs.
const ESC = 0x1b, GS = 0x1d, LF = 0x0a;

const ENTIDADES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
// shortcut: tira os acentos porque a página de código varia por impressora; trocar por ESC t + CP860 quando soubermos o modelo.
const texto = (s: string) =>
  s.replace(/&(amp|lt|gt|quot|#39);/g, (e) => ENTIDADES[e]).replace(/[\u00a0\u202f]/g, " ").replace(/×/g, "x")
    .replace(/·/g, "-").replace(/»/g, ">").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7e]/g, "?");

// Quebra por palavra; palavra maior que a linha é cortada.
function quebrar(s: string, w: number) {
  const linhas: string[] = [];
  let atual = "";
  for (const palavra of s.split(" ").filter(Boolean)) {
    let p = palavra;
    while (p.length > w) { if (atual) { linhas.push(atual); atual = ""; } linhas.push(p.slice(0, w)); p = p.slice(w); }
    if (!p) continue;
    if (!atual) atual = p;
    else if (atual.length + 1 + p.length <= w) atual += " " + p;
    else { linhas.push(atual); atual = p; }
  }
  if (atual) linhas.push(atual);
  return linhas.length ? linhas : [""];
}

// "Nome ....... R$ 10,00": o nome quebra, o valor fica à direita da última linha.
function duasColunas(a: string, b: string, w: number) {
  const linhas = quebrar(a, Math.max(1, w - b.length - 1));
  const ultima = linhas.pop()!;
  return [...linhas, ultima + " ".repeat(Math.max(1, w - ultima.length - b.length)) + b];
}

export function escpos(html: string, largura: 58 | 80): Uint8Array {
  const cols = largura === 58 ? 32 : 48;
  const out: number[] = [ESC, 0x40, ESC, 0x45, 1]; // reinicia + negrito (o cupom em HTML é todo 900)
  const emitir = (linhas: string[], centro = false, tamanho = 0) => {
    out.push(ESC, 0x61, centro ? 1 : 0, GS, 0x21, tamanho);
    for (const l of linhas) { for (let i = 0; i < l.length; i++) out.push(l.charCodeAt(i)); out.push(LF); }
  };
  const corpo = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf("</body>"));
  const abertos: string[] = []; // "tag classes" de cada elemento aberto
  let atual = "";
  let spans: string[] = [];
  for (const [, fecha, tag, attrs, txt] of corpo.matchAll(/<(\/?)(\w+)([^>]*)>|([^<]+)/g)) {
    if (txt) { atual += texto(txt); continue; }
    if (tag === "hr") { emitir(["-".repeat(cols)]); continue; }
    if (!fecha) { abertos.push(`${tag} ${attrs.match(/class="([^"]*)"/)?.[1] ?? ""}`); continue; }
    const [, classes = ""] = abertos.pop()!.split(/ (.*)/);
    const cls = classes.split(" ");
    const recuo = abertos.some((a) => a.split(" ").includes("obs")) || cls.includes("obs") ? "  " : "";
    if (tag === "span") { spans.push(atual.trim()); atual = ""; continue; }
    if (cls.includes("l")) {
      const grande = cls.includes("total") || cls.includes("t");
      emitir(duasColunas(spans[0] ?? "", spans[1] ?? "", cols - recuo.length).map((l) => recuo + l), false, grande ? 0x01 : 0);
      spans = [];
      continue;
    }
    const t = atual.trim();
    atual = "";
    if (!t) continue;
    const dobro = cls.includes("g"); // largura e altura dobradas: cabe metade das colunas
    const alto = tag === "h1" || cls.includes("t") || cls.includes("total");
    emitir(quebrar(t, (dobro ? cols / 2 : cols) - recuo.length).map((l) => recuo + l),
      tag === "h1" || cls.includes("c"), dobro ? 0x11 : alto ? 0x01 : 0);
  }
  out.push(ESC, 0x64, 4, GS, 0x56, 66, 0); // avança o papel e corta (quem não tem guilhotina ignora)
  return Uint8Array.from(out);
}
