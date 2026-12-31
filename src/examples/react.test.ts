import { defineProject } from "../definitions/project.public.ts";
import { testRule } from "../definitions/testing.public.ts";
import { react } from "./react.ts";

const screen = "src/orders/screen.tsx";
const direct = 'import { useEffect } from "react";';

function forbidden(source: string) {
  return { files: { [screen]: source }, at: [{ file: screen, line: 1 }] } as const;
}

testRule(react, {
  project: defineProject({ rules: [react] }),
  id: "react/no-product-effects",
  valid: [
    { [screen]: 'import { useSyncExternalStore } from "react";' },
    { [screen]: 'import type React from "react";' },
    { [screen]: 'import * as React from "react"; React.createElement("p");' },
  ],
  invalid: [
    forbidden(direct),
    forbidden('import { useLayoutEffect } from "react";'),
    forbidden('import { useInsertionEffect } from "react";'),
    forbidden('const R = await import("react"); R.useEffect(run);'),
    { files: { "public/app.jsx": direct }, at: [{ file: "public/app.jsx", line: 1 }] },
    forbidden('import { useEffect as sync } from "react";'),
    forbidden('import * as R from "react"; R.useEffect(run);'),
    forbidden('import React from "react"; React.useEffect(run);'),
    forbidden('const { useEffect } = require("react");'),
  ],
});
