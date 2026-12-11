import assert from "node:assert/strict";
import { test } from "node:test";
import { variantesWhats } from "./telefone.ts";

test("celular com e sem o 9 depois do DDD são o mesmo contato", () => {
  assert.deepEqual(variantesWhats("5566992402445"), ["5566992402445", "556692402445"]);
  assert.deepEqual(variantesWhats("556692402445"), ["556692402445", "5566992402445"]);
  assert.deepEqual(variantesWhats("12025550123"), ["12025550123"]);
});
