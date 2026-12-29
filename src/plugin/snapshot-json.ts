import type { PluginModule } from "./modules.public.ts";

// Many re-exports can share one dependency with hundreds of selections.
// Keep a single copy and restore the original link when crossing runtimes.
function packModule(module: PluginModule) {
  if (!module.forwards.length) return module;

  const ids = new Map(module.dependencies.map((edge, index) => [edge, index]));
  const forwards = module.forwards.map(({ dependency, ...rest }) => ({
    ...rest,
    dependency: ids.get(dependency) ?? dependency,
  }));

  return { ...module, forwards };
}

function unpackModule(module: ReturnType<typeof packModule>): [string, PluginModule] {
  const forwards = module.forwards.map(({ dependency, ...rest }) => {
    const edge = typeof dependency === "number" ? module.dependencies[dependency] : dependency;

    if (!edge) throw new Error(`Missing re-export dependency in "${module.file}".`);

    return { ...rest, dependency: edge };
  });
  return [module.file, { ...module, forwards }];
}

// Bun cannot decode a V8 snapshot. The tags belong to the private snapshot schema.
export function encodeCollection(key: string, value: unknown) {
  if (value instanceof Set) return { $set: [...value] };

  if (value instanceof Map) {
    if (key === "modules") return { $modules: Array.from(value.values(), packModule) };

    return { $map: [...value] };
  }

  return value;
}

export function decodeCollection(_key: string, value: unknown) {
  if (value && typeof value === "object") {
    if ("$modules" in value && Array.isArray(value.$modules))
      return new Map(value.$modules.map(unpackModule));

    if ("$map" in value && Array.isArray(value.$map)) return new Map(value.$map);

    if ("$set" in value && Array.isArray(value.$set)) return new Set(value.$set);
  }

  return value;
}
