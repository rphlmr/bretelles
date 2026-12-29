export {
  createFixture,
  runLint,
  type LintFixture,
  type LintResult,
} from "./definitions/testing.public.ts";
export { definePortableModule, type PortableModule } from "./definitions/portable.public.ts";
export {
  inspectDeclarations,
  testDeclarations,
  type DeclarationLeak,
} from "./verification/declarations.public.ts";
export { testConsumer, verifyConsumer } from "./verification/consumer.public.ts";
export { testLint, verifyLint } from "./verification/lint.public.ts";
