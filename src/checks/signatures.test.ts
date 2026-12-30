import assert from "node:assert/strict";
import { test } from "node:test";

import { readProject } from "../index.ts";
import { mayHaveExternalSignature } from "../signatures.ts";
import { createFixture } from "../testing.ts";

await test("Signature hints depend on the caller and type syntax, independently of arity or project names", () => {
  using fixture = createFixture({
    files: {
      "tsconfig.json": JSON.stringify({ compilerOptions: { experimentalDecorators: true } }),
      "api.ts": `
      function local(a,b,c) {}
      interface BillingEndpoints { pay: (a:A,b:B,c:C)=>void }
      const own: LocalHandler = (a,b,c) => 0;
      const queried: typeof handler = (a,b,c) => 0;
      const indexed: Api["open"] = (a) => 0;
      const optional: NonNullable<Api["open"]> = (a,b) => 0;
      type Decorator = <T>(target:object,key:string,descriptor:TypedPropertyDescriptor<T>)=>void;
      class Service { constructor(@Inject() dep:A) {} }
      listen((event)=>event);
    `,
    },
  });
  const project = readProject({ root: fixture.root });
  const signatures = project.modules.get("api.ts")?.signatures;
  assert.ok(signatures);
  assert.deepEqual(
    signatures.filter(mayHaveExternalSignature).map(({ name }) => name),
    ["queried", "indexed", "optional", "Decorator", "constructor", "callback"],
  );
  assert.deepEqual(
    signatures.filter((s) => !mayHaveExternalSignature(s)).map(({ name }) => name),
    ["local", "pay", "own"],
  );
});

await test("Constructor hints honor imported aliases, stream hooks and local shadowing", () => {
  using fixture = createFixture({
    files: {
      "hooks.ts": `
      import { Transform as Stream, Writable as Sink } from "node:stream";
      import { Transform, Writable, Proxy as Wrapper } from "other";
      import { Writable as Legacy } from "stream";
      new Stream({transform(chunk,enc,next){}, other(a,b,c){}});
      new Sink({write(chunk,enc,next){}});
      new Proxy(handler, {get(target,key,receiver){}, helper(a,b,c){}});
      new Legacy({writev(chunks,done){}});
      new Transform({transform(a,b,c){}});
      new Writable({write(a,b,c){}});
      new Wrapper(handler, {get(a,b,c){}});
      new Proxy({get(a,b,c){}}, {});
      new Sink({helper(a,b,c){}});
      function setup(Stream) { new Stream({transform(a,b,c){}}); }
    `,
    },
  });
  const signatures = readProject({ root: fixture.root }).modules.get("hooks.ts")?.signatures;
  assert.ok(signatures);
  assert.deepEqual(
    signatures.filter(mayHaveExternalSignature).map(({ name }) => name),
    ["transform", "write", "get", "writev"],
  );
});

await test("signature hints follow expression wrappers and stop at calls and conditions", () => {
  using fixture = createFixture({
    files: {
      "hooks.ts": [
        'import { Writable as Stream } from "node:stream";',
        'const save: Handlers["save"] = ((a,b,c)=>{});',
        "const named: typeof handler = (function inner(a,b,c) {});",
        "const other: typeof handler = bind(((a,b,c)=>{}));",
        "new (Stream)(({write: ((a,b,c)=>{})} as Options));",
        "new Stream(({write(a,b,c){}}));",
        "new Stream(bind({write: ((a,b,c)=>{})}));",
        "items.map(((a,b,c)=>{}) satisfies Handler);",
        "items.map(((a,b,c)=>{}) as Handler);",
        "new Client((((a,b,c)=>{}))!);",
        "items.map(((a,b,c)=>{})());",
        "items.map(enabled ? ((a,b,c)=>{}) : fallback);",
      ].join("\n"),
    },
  });
  const signatures = readProject({ root: fixture.root }).modules.get("hooks.ts")?.signatures;
  assert.ok(signatures);
  assert.deepEqual(
    signatures.map((s) => [s.line, s.name, s.annotation?.kind, s.callback, s.options?.property]),
    [
      [2, "save", "indexed", false, undefined],
      [3, "inner", "query", false, undefined],
      [4, "callback", undefined, true, undefined],
      [5, "write", undefined, false, "write"],
      [6, "write", undefined, false, "write"],
      [7, "write", undefined, false, undefined],
      [8, "callback", undefined, true, undefined],
      [9, "callback", undefined, true, undefined],
      [10, "callback", undefined, true, undefined],
      [11, "callback", undefined, false, undefined],
      [12, "callback", undefined, false, undefined],
    ],
  );
  assert.deepEqual(
    signatures.filter(mayHaveExternalSignature).map((s) => s.line),
    [2, 3, 4, 5, 6, 8, 9, 10],
  );
});
