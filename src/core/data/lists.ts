import schemas from "../generated/schemas.json" with { type: "json" };

interface JsonSchema {
  readonly type?: string;
  readonly pattern?: string;
  readonly $ref?: string;
  readonly items?: JsonSchema;
  readonly properties?: Readonly<Record<string, JsonSchema>>;
  readonly propertyNames?: JsonSchema;
  readonly $defs?: Readonly<Record<string, JsonSchema>>;
}

const BASE = "https://example.invalid/madori/1.0/";
const SCHEMAS = schemas as unknown as Readonly<Record<string, JsonSchema>>;
const schemaOf = (file: string): JsonSchema => SCHEMAS[BASE + file]!;
const CORE = schemaOf("core.schema.json");
const ID_PATTERN = CORE.$defs!.id!.pattern!;

// Every $ref in the generated schemas is "<file>#/$defs/<name>".
function defOf(ref: string): readonly [name: string, def: JsonSchema] {
  const [file, pointer] = ref.split("#/$defs/") as [string, string];
  return [pointer, schemaOf(file).$defs![pointer]!];
}

function* properties(schema: unknown): Generator<readonly [string, JsonSchema]> {
  if (schema === null || typeof schema !== "object") return;
  for (const [k, v] of Object.entries(schema)) {
    if (k === "properties" && v !== null && typeof v === "object") yield* Object.entries(v as Record<string, JsonSchema>);
    yield* properties(v);
  }
}

export const ID = new RegExp(ID_PATTERN);

export const DOCUMENT_FIELDS: readonly string[] = Object.keys(schemaOf("madori.schema.json").properties!);

export const NODE_ID_TABLES: ReadonlySet<string> = new Set(
  [...properties(SCHEMAS)].flatMap(([name, schema]) =>
    schema.$ref !== undefined && defOf(schema.$ref)[1].propertyNames?.pattern === ID_PATTERN ? [name] : [],
  ),
);

export const PLANE_ELEMENTS: readonly { readonly list: string; readonly kind: string }[] = Object.entries(
  CORE.$defs!.level!.properties!,
).flatMap(([list, schema]) => {
  if (schema.type !== "array" || schema.items?.$ref === undefined) return [];
  return [{ list, kind: defOf(schema.items.$ref)[0] }];
});
export const PLANE_LISTS: readonly string[] = PLANE_ELEMENTS.map((e) => e.list);
// The fields of a level, building floor, or component body that hold its content, in the order a
// component body is walked whatever order it is written in, as the reference does (S91).
export const PLANE_FIELDS: readonly string[] = ["nodes", ...PLANE_LISTS];
