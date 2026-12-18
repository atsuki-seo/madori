# Search benchmark

This harness measures how a search index over madori data behaves in its worst cases.
It is a prototype for a madori-specific store. It is not part of the conformant implementation in `src/`.

## Modules

| File | Owns |
| --- | --- |
| `model.ts` | The shared types and vocabularies. No state. |
| `gen-doc.ts` | A generator of resolved madori documents that pass `validate` with no error. |
| `ingest.ts` | Turning a resolved document into `UnitRecord`s through the core `validate` and `build`. |
| `columnar.ts` | `CorpusBuilder`, `decode`, and the columnar query engine. |
| `shape.ts` | The shape-pattern engine over `ShapeChunk`s. |
| `oracle.ts` | A naive query engine over `UnitRecord`s, written independently of the columnar engine. |
| `synth.ts` | Large synthetic `UnitRecord` streams, from knobs and a seed. |
| `scenarios.ts` | The table of scenarios: dataset knobs, queries, and targets. |
| `harness.ts` | The command line that runs scenarios and reports. |

## Data shapes

### UnitRecord

One unit as plain values. `null` means unknown (SPEC 3.4).
`features` holds the codes of build features whose entry has no `status` or has `status: installed`.
`id` is a dense row id from 0, assigned by the producer of the stream.

### Shape

The connection graph of one unit (SPEC 9.7).
Node 0 is the pseudo node `exterior`. Node `i > 0` is a space, and `kinds[i]` is its space kind.
`links` holds one pair of node indices per connection, so a pair repeats when two virtual edges join the same spaces.

### Corpus

The columnar form of a record stream. `CorpusBuilder` builds it, and nothing changes it afterwards.
Unknown values use sentinels: `UNKNOWN_U8`, `UNKNOWN_U32`, `UNKNOWN_I16`, and `TRI_UNKNOWN` for the two booleans.
Feature bit `i` of `featLo` is `FEATURES[i]`, and bit `i` of `featHi` is `FEATURES[32 + i]`.

Shapes live in a `ShapeStore` of `ShapeChunk`s in CSR form, so a store larger than memory can stream from disk.
Each chunk carries a 64-bit Bloom mask per shape, two words at `2*i` and `2*i + 1`.
The mask holds `pairBit(kindA, kindB)` for every link's unordered kind pair.
A clear bit proves that a pair is absent. A set bit proves nothing.

## Query semantics

A `Query` is a `Pred` tree with an optional sort and a page.
The tree is evaluated in Kleene three-valued logic:

- A leaf on an unknown value is unknown.
- `not` of unknown is unknown.
- `and` is false if any child is false, else unknown if any child is unknown, else true.
- `or` is true if any child is true, else unknown if any child is unknown, else false.
- `known`, `hasAll`, `hasAny`, and `shape` are never unknown.
- `in` on `layout` or `dir8` is unknown when the value is unknown, else true when the value is in the list.
- `range` is inclusive at both ends, and an absent bound is open.
- A row matches only when the tree is true.

`orderBy` sorts the matching rows. Rows whose sort value is unknown come last in both directions.
Ties, and the order without `orderBy`, go by id ascending.
The result has the total `count`, the `ids` of rows `offset` to `offset + limit - 1`, and `hitHash`, the `HitHasher` digest of every matching id.

### Shape patterns

- `noLink`: no link joins a node whose kind is in `from` with a node whose kind is in `to`.
- `reachAvoiding`: every node whose kind is in `targets` is reachable from node 0 by a path whose inner nodes all have kinds outside `avoid` and outside `targets`. It is false when the unit has no target node.
- `cycle`: the links that do not touch node 0 contain a cycle. A repeated pair counts once.
- `clique`: `size` distinct nodes of kind `of` are pairwise linked. Its cost is exponential in the worst case, on purpose.

### Budget

Each query runs under a wall-clock deadline. Engines check `performance.now()` at least every 65,536 rows or search steps, and throw `BudgetExceeded` once the deadline has passed.
A scenario reports a budget overrun as a result, not as a crash.
