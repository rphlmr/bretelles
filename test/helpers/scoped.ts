import {
  definePlugin,
  defineRules,
  exportsUsedOnlyBy,
  firstMatchingImport,
  noCycles,
  noImports,
  onImport,
  onProject,
  referencedOnce,
} from "../../src/plugin.ts";

const sources = { include: ["src/**"] };

const ordered = firstMatchingImport(
  defineRules({
    first: { guideline: "Use the entry.", create: noImports(() => "First.") },
    fallback: { guideline: "Use the API.", create: noImports(() => "Fallback.") },
  }),
);
const direct = defineRules({
  direct: { guideline: "Use the API.", create: onImport(() => "Direct.") },
});
export const imports = definePlugin({ name: "shop", sources, rules: [...ordered, ...direct] });

export const target = "src/store/private.ts";
export const caller = "src/view/page.ts";
const register = {
  guideline: "Register each page.",
  create: onProject(() => [
    { at: { file: caller, line: 1, column: 1 }, related: target, message: "Missing." },
    { at: { file: caller, line: 2, column: 1 }, message: "Unrelated." },
  ]),
};
export const unknown = definePlugin({ name: "shop", sources, rules: defineRules({ register }) });
export const bounded = definePlugin({
  name: "shop",
  sources,
  rules: defineRules({ register: { ...register, relatedFiles: [caller] } }),
});

const rules = defineRules({
  register: {
    guideline: "Register each page.",
    create: referencedOnce({
      from: "pages/**",
      createdBy: { file: "factory.ts", name: "page" },
      in: { file: "app.ts", name: "routes" },
    }),
  },
  features: {
    guideline: "Remove circular feature dependencies.",
    create: noCycles({ groupBy: "features/*", includeTypes: true, followReexports: true }),
  },
  unused: {
    guideline: "Check external callers.",
    create: exportsUsedOnlyBy({ from: "features/**", by: "tests/**" }),
  },
});

const app = { name: "app", sources: { importsOnly: ["tests/**"] } };
export const architecture = definePlugin({ ...app, rules });
export const unbounded = definePlugin({
  ...app,
  rules: [
    ...rules,
    ...defineRules({
      opaque: { guideline: "Check every file.", create: onProject(() => []) },
    }),
  ],
});
