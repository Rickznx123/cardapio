import assert from "node:assert/strict";
import { test } from "node:test";
import { completouTroca, rotuloDesconto } from "./tipos.ts";

test("avisa só quando o ganho completa mais uma troca", () => {
  assert.equal(completouTroca(110, 20, 100), true);   // 90 → 110
  assert.equal(completouTroca(150, 30, 100), false);  // 120 → 150: já tinha a troca
  assert.equal(completouTroca(230, 130, 100), true);  // 100 → 230: segunda troca
  assert.equal(completouTroca(99, 99, 100), false);
  assert.equal(completouTroca(200, 0, 100), false);
});

test("rótulo do desconto junta cupom e pontos", () => {
  assert.equal(rotuloDesconto("ABC", 0), "Cupom ABC");
  assert.equal(rotuloDesconto(null, 150), "150 pontos");
  assert.equal(rotuloDesconto("ABC", 100), "Cupom ABC + 100 pontos");
  assert.equal(rotuloDesconto(null, 0), "Desconto");
});
