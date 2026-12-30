# Source analysis

`readProject` uses the pinned TypeScript compiler and its synchronous program, resolver and AST APIs.
The nearest `tsconfig.json` or `jsconfig.json` supplies the starting point. With neither present,
the scanner uses NodeNext resolution. Native plugins receive plain facts and collections after the
programs have been disposed. The linter still parses the files it visits.

## TypeScript project references

For a solution config with `files: []`, Bretelles follows local `references` recursively.
TypeScript's file lists determine which project owns an importer. A referenced project's
settings take precedence over a parent's broad include. The scanner groups files by
compiler settings and uses each group's aliases and module resolution.

If two sibling configs claim the same file with different options, the scan names the
file and both configs. Narrow their include lists or set `sources.tsconfig` to choose
a single compiler config for this checkout. This explicit choice still honors `extends`
and skips reference discovery. Missing local references and reference cycles fail the scan.
References outside the checkout do not add project owners.

## Component dependencies

The [selected framework compilers](./LINTERS.md#component-formats) identify script
bodies, template expressions and comments. Each script has its own in-memory
module scope. A declaration stays local to its component. The project keeps
one graph node per physical file. Imports in both
directions use the owning project's aliases and package exports. No generated
files are written to the checkout.

Use the framework's own type checker alongside Bretelles for framework diagnostics
and generated types. See [`vue-tsc`](https://vuejs.org/guide/typescript/overview.html),
[`sv check`](https://svelte.dev/docs/cli/sv-check) and
[`astro check`](https://docs.astro.build/en/reference/cli-reference/#astro-check).

| `edge.region.format` | `edge.region.role` |
| --- | --- |
| `"vue"` | `"normal"`, `"setup"`, `"template"` |
| `"svelte"` | `"module"`, `"instance"`, `"template"` |
| `"astro"` | `"server"` for frontmatter, `"client"` for scripts, `"template"` |

Template expressions contribute literal dynamic imports. Computed targets stay
in `module.computed`. An external Vue or Astro script contributes a dependency
at its `src` attribute. The target's own imports belong to the target. URLs are
never downloaded. A Svelte script's `src` does not create an import.

Vue's normal and setup scripts can both contribute written exports. Svelte
module scripts and Astro frontmatter supply the physical module's exports.
Instance props and client-only bindings stay local. Indexed checks can still
inspect imports, signatures and global accesses in those scripts.

For `import * as service`, a template read of `service.db()` selects the
member `db` on the original import. Vue exposes the script imports to the
template when `<script setup>` is present. Vue's tag resolver can match
`<user-service.Db/>` to a namespace called `UserService`. A `v-for` or `v-slot`
alias can change that resolution when Vue compiles inline. If a local alias or
competing setup declaration makes the result ambiguous, rename one binding.

Svelte exposes module bindings to the instance script and both scripts to the
template. `<Child let:service>` shadows an imported `service` in the implicit
default slot. A named slot can still use the import or declare its own
`let:service`. An explicit `slot="default"`, a `let:` on an unslotted HTML
element or a destructured alias with a default or array rest can resolve
differently in client and server builds. If a template reads a conflicting
namespace, Bretelles asks you to rename one binding.
Svelte actions, transitions and animations such as `use:service.db` also select
the referenced member. Passing `service` as a value or reading `service[key]` is
an opaque selection.

Astro exposes frontmatter to the template and keeps client scripts independent.

Use JavaScript, JSX, TypeScript or TSX as supported by the framework. The index
describes source syntax. It does not run preprocessors, expand compiler macros
or infer generated component types. An Astro `<script>` with a static
[JavaScript type](https://html.spec.whatwg.org/multipage/scripting.html#the-script-element)
contributes code. Data blocks such as JSON do not. Unsupported script languages,
a computed Astro script type and external or preprocessed Vue templates stop
analysis with the filename.

## Inventory and resolution

- Inside a Git checkout, Bretelles defaults to tracked and unignored new files.
  Outside Git, it walks the filesystem. An explicit `files` list overrides both.
- The filesystem inventory skips `.git`, `node_modules`, generated output
  directories at package roots and directory symlinks. Declared workspaces keep their identity,
  including packages named `build`.
- Sources include JS, JSX, TS, TSX, MJS, CJS, MTS, CTS and selected component formats. Declarations can aid resolution.
  `bretelles/testing` can inspect emitted declarations separately.
- Both inventories skip the root `bretelles.config.ts` or `bretelles.config.mts` by default. To count the imports of that
  configuration or of test files, match them with `sources.importsOnly`. Their dependencies use
  the same resolver and stay separate from the graph. The scanner skips their other syntax
  checks. Invalid caller syntax can leave the import evidence incomplete.
- Invalid configurations, syntax errors in analyzed modules, noncanonical paths and empty selections
  fail the scan. Bretelles checks TypeScript compiler options before resolving imports,
  even for a targeted check. Use the project's typecheck for semantic errors. Locations are one-based with
  UTF-16 columns.
- Imports include static declarations, reexports, literal dynamic imports, CommonJS `require`,
  import assignments and type queries. A computed specifier is recorded separately. Type and
  runtime destinations can differ for conditional exports. Inline type members preserve their
  own phase, even when the statement retains runtime side effects. These phases describe
  the written syntax. Bretelles does not predict whether a compiler removes an unused import.
- A namespace selection records the first static member, including through parentheses,
  assertions and non-null expressions. `type K = typeof api.key` selects `key` as a type.
  `void typeof api.key` selects it at runtime. Dynamic keys and passing the namespace
  itself to another function keep the selection open.
- A dependency records its original specifier, location, kind, requested bindings, phase,
  canonical target when known, and resolution. A workspace subpath can resolve to a file while
  remaining `undeclared`. If the inventory confirms that target, boundary rules see it
  and selecting it also checks its importers. A package linked through `node_modules` from a separate checkout
  stays `external`. A relative import that reaches source code outside the root remains `outside`.
  The index skips `require` calls when the TypeScript checker resolves the identifier to a
  local implementation or parameter.
- Source text overlays can edit existing analyzed files and `importsOnly` callers. They leave
  configuration execution, manifests and disk contents unchanged. Scans are independent, with no cross-run path or compiler cache.

## Static limits

Graph cycles are strongly connected components with one closed witness per component. With types
enabled, the graph also reports components added or enlarged by type edges. A grouped graph can
follow named reexports through unowned modules. A runtime selection follows a single
`export *` even alongside `export type *`. Multiple possible providers produce an
ambiguous forwarding entry with a `phase`. A type-only path never contributes a
runtime cycle. `findCycles` and `cycleFiles` apply `includeTypes` to both kinds of result.
A scoped scan retains the full graph and selects cycles touching the requested owners or relays.
The same dependency represents a cycle in full and focused checks so native overrides stay stable.

Exported values describe direct top-level variable initializers. Static named imports, namespace
property access with a fixed key, object literals, arrays and common TypeScript wrappers
preserve binding identity. Method chains and their arguments also accept parentheses,
type arguments, assertions and literal keys, including templates without substitutions.
Spreads, duplicate object keys and unsupported expressions are opaque. Matching a factory uses its
direct source binding. Default declarations export `default`. A call in the same file uses
the binding's own name if exported, otherwise its unique public alias. Multiple aliases
without an exported local name are ambiguous. A registry containing that reference is
unverifiable. Wrapper functions and arbitrary reexport chains require an explicit project decision.
The scanner never evaluates an initializer or infers whether a runtime branch executes.

Direct exports include named functions with bodies, classes, enums and initialized variables.
Local references use symbol identity, including shorthand properties. A shadowing parameter
does not count as a use. A named import is evidence of a dependency even if the caller never
invokes it. Consumers in other projects and computed imports can be invisible.

Global accesses use the TypeScript checker for local bindings and track static access paths and
destructuring. Reassignment, computed names, dynamic dispatch and arbitrary data flow can be
ambiguous. Signature metadata describes the syntax and its immediate context. The project decides
which external contracts need review.

The CLI imports executable project configuration from the current working directory. Only use
trusted configuration. The scanned source root supplies data to the compiler, with external code
execution disabled in the compiler API. Test utilities that run linters or consumers are separate,
explicit operations for trusted projects.
