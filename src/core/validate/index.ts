import type { DataMap } from "../evaluate/data.ts";
import { buildingIssues } from "./building.ts";
import { equipmentIssues } from "./equipment.ts";
import { heightIssues } from "./heights.ts";
import { idIssues } from "./ids.ts";
import type { Issue } from "./issue.ts";
import { layoutIssues } from "./layout.ts";
import { buildModel, type DocModel } from "./model.ts";
import { openingIssues } from "./openings.ts";
import { planeIssues } from "./plane.ts";
import { schemaIssues } from "./schema.ts";
import { siteIssues } from "./site.ts";

const GROUPS: readonly ((m: DocModel) => Issue[])[] = [
  idIssues,
  planeIssues,
  openingIssues,
  equipmentIssues,
  heightIssues,
  layoutIssues,
  buildingIssues,
  siteIssues,
];

// SPEC 8.1: the validation stage runs only on a document that passed the schema stage (S49).
export function validate(doc: DataMap): { items: Issue[] } {
  const schema = schemaIssues(doc);
  if (schema.length > 0) return { items: schema };
  const model = buildModel(doc);
  return { items: GROUPS.flatMap((group) => group(model)) };
}
