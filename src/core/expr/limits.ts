// SPEC sets only `elements` (5.6). Past the others JavaScript fails without a rule code, which SPEC 2.2
// does not allow. README lists each with its code.
export const LIMITS = {
  elements: 100_000,
  expressionDepth: 256,
  numberBits: 65_536,
  decimalExponent: 4_000,
  templateWidth: 1_000,
  templateLength: 1_000_000,
  includeDepth: 64,
  yamlDepth: 256,
  changePathKeys: 64,
  numberMagnitude: 2 ** 53,
  arcPoints: 1_000,
} as const;

export const BEYOND_SPEC = "a limit of this implementation, not of SPEC";
