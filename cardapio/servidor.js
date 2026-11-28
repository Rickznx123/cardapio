// Entrada da imagem Docker (VPS). Serve /_next/static da memória, já comprimido no build (brotli/gzip),
// em vez de o Next ler e comprimir cada arquivo a cada visita. O resto vai para o server.js do Next.
// `node servidor.js --comprimir` (no build) gera os .br/.gz ao lado de cada arquivo de .next/static.
/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS puro, roda com `node` fora do build */
const fs = require("fs");
const http = require("http");
const path = require("path");
const zlib = require("zlib");

const RAIZ = path.join(__dirname, ".next", "static");
const TIPOS = {
  ".js": "application/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json",
  ".svg": "image/svg+xml", ".txt": "text/plain; charset=utf-8", ".woff2": "font/woff2", ".woff": "font/woff",
  ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".ico": "image/x-icon",
};
const COMPRIMIVEL = new Set([".js", ".css", ".json", ".svg", ".txt"]);

function listar(dir) {
  return fs.readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? listar(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

if (process.argv[2] === "--comprimir") {
  for (const f of listar(RAIZ)) {
    if (!COMPRIMIVEL.has(path.extname(f))) continue;
    const dados = fs.readFileSync(f);
    fs.writeFileSync(`${f}.br`, zlib.brotliCompressSync(dados, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }));
    fs.writeFileSync(`${f}.gz`, zlib.gzipSync(dados, { level: 9 }));
  }
  process.exit(0);
}

// "/_next/static/chunks/x.js" -> { tipo, cru, br?, gz? }
const arquivos = new Map();
for (const f of fs.existsSync(RAIZ) ? listar(RAIZ) : []) {
  const ext = path.extname(f);
  if (ext === ".br" || ext === ".gz") continue;
  const ler = (s) => (fs.existsSync(f + s) ? fs.readFileSync(f + s) : null);
  const url = "/_next/static/" + path.relative(RAIZ, f).split(path.sep).join("/");
  arquivos.set(url, { tipo: TIPOS[ext] ?? "application/octet-stream", cru: fs.readFileSync(f), br: ler(".br"), gz: ler(".gz") });
}

function servir(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  const a = arquivos.get(req.url.split("?")[0]);
  if (!a) return false; // desconhecido: o Next responde (404 etc.)
  // shortcut: não lê pesos q=0 do Accept-Encoding (nenhum navegador manda q=0 para br/gzip).
  const aceita = req.headers["accept-encoding"] ?? "";
  const [corpo, cod] = a.br && /\bbr\b/.test(aceita) ? [a.br, "br"] : a.gz && /\bgzip\b/.test(aceita) ? [a.gz, "gzip"] : [a.cru, null];
  const cab = { "Content-Type": a.tipo, "Content-Length": corpo.length, "Cache-Control": "public, max-age=31536000, immutable" };
  if (a.br || a.gz) cab.Vary = "Accept-Encoding";
  if (cod) cab["Content-Encoding"] = cod;
  res.writeHead(200, cab);
  res.end(req.method === "HEAD" ? undefined : corpo);
  return true;
}

// O server.js do Next cria o servidor com http.createServer(listener): intercepta só os estáticos.
const criar = http.createServer;
http.createServer = function (...args) {
  const i = args.findIndex((a) => typeof a === "function");
  const next = args[i];
  args[i] = (req, res) => servir(req, res) || next(req, res);
  return criar.apply(this, args);
};
require("./server.js");
