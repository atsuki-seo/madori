import pkg from "../../../package.json" with { type: "json" };

export const EVALUATOR = { name: "madori-ts-evaluator", version: pkg.version } as const;
