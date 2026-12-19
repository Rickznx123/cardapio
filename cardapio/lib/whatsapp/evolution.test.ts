import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { enviarTexto } from "./evolution.ts";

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
