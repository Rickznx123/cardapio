import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { enviarTexto, numeroInexistente } from "./evolution.ts";

process.env.EVOLUTION_API_URL = "http://evolution.teste";
process.env.EVOLUTION_API_KEY = "x";
const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

test("Evolution respondeu erro: tenta de novo uma vez", async () => {
  let n = 0;
  globalThis.fetch = async () => (++n === 1
    ? Response.json({ message: "Connection Closed" }, { status: 500 }) : Response.json({ key: { id: "abc" } }));
  assert.equal(await enviarTexto("loja", "55", "oi"), "abc");
  assert.equal(n, 2);
});

test("sem resposta da Evolution: não repete (poderia duplicar)", async () => {
  let n = 0;
  globalThis.fetch = async () => { n++; throw new TypeError("fetch failed"); };
  await assert.rejects(enviarTexto("loja", "55", "oi"), /fetch failed/);
  assert.equal(n, 1);
});

test("número sem WhatsApp: não repete e é reconhecido como permanente", async () => {
  let n = 0;
  globalThis.fetch = async () => { n++; return Response.json({ status: 400, error: "Bad Request", response: { message: [{ jid: "5500000000000@s.whatsapp.net", exists: false, number: "5500000000000" }] } }, { status: 400 }); };
  const erro = await enviarTexto("loja", "5500000000000", "oi").catch((e) => e);
  assert.equal(n, 1);
  assert.ok(numeroInexistente(erro));
  assert.equal(numeroInexistente(new Error('Evolution 500: {"message":"Connection Closed"}')), false);
  assert.equal(numeroInexistente(new TypeError("fetch failed")), false);
});
