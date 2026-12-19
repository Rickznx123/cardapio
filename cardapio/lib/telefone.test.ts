import assert from "node:assert/strict";
import { test } from "node:test";
import { mascaraTelefone, variantesWhats } from "./telefone.ts";

test("celular com e sem o 9 depois do DDD são o mesmo contato", () => {
  assert.deepEqual(variantesWhats("5566992402445"), ["5566992402445", "556692402445"]);
  assert.deepEqual(variantesWhats("556692402445"), ["556692402445", "5566992402445"]);
  assert.deepEqual(variantesWhats("12025550123"), ["12025550123"]);
});

test("máscara aceita o +55 do preenchimento automático sem cortar o número", () => {
  assert.equal(mascaraTelefone("+55 65 99999-1234"), "(65) 99999-1234");
  assert.equal(mascaraTelefone("+55 65 3333-1234"), "(65) 3333-1234");
  assert.equal(mascaraTelefone("55999991234"), "(55) 99999-1234");
});
