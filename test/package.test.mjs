import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

import { checkGuide } from "./guide.mjs";

test("an installed project uses the public API and CLI without a linter", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "bretelles-app-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const [archive] = JSON.parse(
    execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", cwd], {
      encoding: "utf8",
    }),
  );
  const write = (file, text) => writeFileSync(join(cwd, file), text);
  write("package.json", '{"private":true,"type":"module"}');
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  execFileSync(
    "npm",
    [
      "install",
      "--prefer-offline",
      "--ignore-scripts",
      "--no-fund",
      "--no-audit",
      `./${archive.filename}`,
      "xstate@5.33.4",
      `@types/node@${manifest.devDependencies["@types/node"]}`,
    ],
    { cwd },
  );
  const bin = join(cwd, "node_modules/.bin");
  const check = (status, ...args) => {
    const run = spawnSync(join(bin, "bretelles"), ["check", ...args], { cwd, encoding: "utf8" });
    assert.equal(run.status, status, run.stdout + run.stderr);
    return run.stdout;
  };
  assert.match(check(0, "--help"), /bretelles.config.ts/);
  check(2);
  const init = () =>
    spawnSync(join(bin, "bretelles"), ["init", "--react"], { cwd, encoding: "utf8" });
  assert.equal(init().status, 0);
  assert.equal(init().status, 2);
  write("page.tsx", 'import { useEffect } from "react";');
  assert.equal(JSON.parse(check(1, "--json")).issues[0].ruleId, "react/no-product-effects");
  write(
    "bretelles.config.ts",
    [
      ...Object.keys(manifest.exports).map((key) => `import "${key.replace(/^\./, "bretelles")}";`),
      'import { defineProject } from "bretelles";',
      'import { maxParameters } from "bretelles/signatures";',
      'import { react } from "bretelles/presets";',
      "export default defineProject({rules:[maxParameters({max:2})],presets:[react()]});",
    ].join("\n"),
  );
  execFileSync(
    join(bin, "tsc"),
    ["--strict", "--module", "nodenext", "--noEmit", "--types", "node", "bretelles.config.ts"],
    { cwd },
  );
  mkdirSync(join(cwd, "app/src/orders"), { recursive: true });
  mkdirSync(join(cwd, "app/src/basket"));
  write("app/bretelles.config.ts", 'throw Error("untrusted policy");');
  write("app/src/orders/service.ts", "export const save=()=>1;");
  write(
    "app/src/orders/api.public.ts",
    'import {save} from "./service.ts"; export const submit=()=>save();',
  );
  write("app/src/basket/page.ts", 'import {submit} from "../orders/api.public.ts"; submit();');
  const scan = (status, ...args) => JSON.parse(check(status, "--root", "app", "--json", ...args));
  assert.deepEqual(scan(0).issues, []);
  write(
    "app/src/basket/page.ts",
    'import {save} from "../orders/service.ts";\n// oxlint-disable-next-line\nexport function submit(a,b,c){save()}\nimport {useEffect} from "react";',
  );
  assert.deepEqual(
    scan(1)
      .issues.map((i) => i.code)
      .toSorted(),
    ["lint_disable", "max_parameters", "private_import", "restricted_import"],
  );
  assert.ok(scan(1, "src/orders/service.ts").issues.some((i) => i.code === "private_import"));

  await checkGuide(t, cwd);
});
