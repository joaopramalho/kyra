import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { parse } from "yaml";

test("production dependencies retain reviewed security updates",async()=>{
  const admin=JSON.parse(await readFile(new URL("../../apps/admin/package.json",import.meta.url),"utf8"));
  const workspace=parse(await readFile(new URL("../../pnpm-workspace.yaml",import.meta.url),"utf8"));
  assert.equal(admin.dependencies.next,"16.4.6");
  assert.equal(admin.devDependencies["@next/eslint-plugin-next"],"16.4.6");
  assert.equal(workspace.overrides.dompurify,"3.5.1");
  assert.equal(workspace.overrides.ws,"8.23.4");
  assert.equal(admin.devDependencies.vite,"8.3.8");
  assert.equal(workspace.overrides["vite@>=8.0.0 <8.3.8"],"8.3.8");
});
