import schemas from "../generated/schemas.json" with { type: "json" };

const LEVEL = schemas["https://example.invalid/madori/1.0/core.schema.json"].$defs.level.properties;

export const PLANE_ELEMENTS: readonly { readonly list: string; readonly kind: string }[] = Object.entries(LEVEL).flatMap(
  ([list, schema]) => {
    if (!("type" in schema && schema.type === "array" && "items" in schema)) return [];
    const ref = schema.items.$ref;
    return [{ list, kind: ref.slice(ref.lastIndexOf("/") + 1) }];
  },
);
export const PLANE_LISTS: readonly string[] = PLANE_ELEMENTS.map((e) => e.list);
