# Conformance adapters

`scripts/conformance.ts` feeds each fixture in `conformance/fixtures/<kind>/` to
`scripts/adapters/<kind>.ts`. A kind with no file here counts as `unimplemented`.

An adapter default-exports one function:

```ts
import type { Value } from "../lib/fixtures.ts";

export default (input: Value): unknown => {
  // call the TypeScript implementation and return the fixture's `expect` shape
};
```

- `input` is the fixture's `input`, decoded by `decode` in `scripts/lib/fixtures.ts`: numbers are
  `Num` (exact `bigint` numerator and denominator, reduced), `$date` and `$datetime` are `DateValue`,
  and everything else is plain JSON. Convert these into whatever the implementation takes.
- Return `{ok: <value>}`, `{error: {kind: "eval", code, path}}` for an evaluation failure (`message` is
  allowed and ignored), or `{error: {kind: "rejected"}}` when `build` returned `{ok: false}`. The
  function may return a Promise.
- Values use the fixture encoding from `conformance/FORMAT.md` ("Values"). A number may be a JS
  `number`, a `bigint`, a `Num`, `{"$int": "..."}`, or `{"$frac": "n/d"}`. All compare by rational
  value, so `1`, `1n`, and `{"$frac": "1/1"}` are equal.
- Let implementation bugs throw. An adapter that throws fails the case, even one listed in
  `conformance/divergences.yaml`.

`compareExpect` in `scripts/lib/fixtures.ts` decides what is compared (plan decision D14), not the
adapter. Return every field, including the ones the comparison ignores.
