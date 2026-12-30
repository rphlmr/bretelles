import { definePlugin } from "../src/plugin.ts";
import { adapterRules } from "./adapters.ts";
import { sourceRules, testFiles } from "./source.ts";
import { layoutRules } from "./layout.ts";

export default definePlugin({
  name: "bretelles",
  sources: { importsOnly: ["oxlint.config.ts", ...testFiles] },
  rules: [...adapterRules, ...sourceRules, ...layoutRules],
});
