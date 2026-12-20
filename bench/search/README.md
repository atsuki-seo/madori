# Search benchmark

This harness measures how a search index over madori data behaves in its worst cases.
It is a prototype for a madori-specific store. It is not part of the conformant implementation in `src/`.

## Modules

| File | Owns |
| --- | --- |
| `model.ts` | The shared types and vocabularies. No state. |
| `gen-layout.ts` | `generateLayout`: a planar partition of a unit into rectangles, with doors and windows, and its `Shape`. |
| `gen-doc.ts` | `generateDocument`: a resolved madori document built from one layout. It passes `validate` with no error. |
| `ingest.ts` | Turning a resolved document into `UnitRecord`s through the core `build`. |
| `columnar.ts` | `CorpusBuilder`, `decode`, and the columnar query engine. |
| `shape.ts` | The shape-pattern engine over `ShapeChunk`s. |
| `shape-file.ts` | A shape store on disk that streams chunk by chunk. |
| `oracle.ts` | A naive query engine over `UnitRecord`s. It imports only `model.ts`. |
| `synth.ts` | Large synthetic `UnitRecord` streams from knobs and a seed, built in worker threads. |
| `scenarios.ts` | The table of scenarios: dataset knobs, queries, provisional targets, and the calibration of query thresholds. |
| `updates.ts` | The write-side scenarios: ingest, ruleset bump, and change ripple. |
| `report.ts` | The `Measurement` record that every runner emits. |
| `harness.ts` | The command line that runs scenarios and writes the report. |
| `bitmaps.ts` | `buildBitmaps`: one bitset per value, which the leaves `in`, `is`, `hasAll`, `hasAny` and `known` read 32 rows at a time. |
| `sorted.ts` | `buildSortIndexes`: one row permutation per numeric field, and the walks and counts that page through it. |
| `summaries.ts` | `buildBlockSummaries`: the minimum, maximum and unknown count of each numeric field per block of 65,536 rows. |
| `parallel.ts` | `QueryPool`: splits a query's rows across worker threads and merges the parts. `parallel-worker.ts` is its worker. |
| `compare.ts` | The command line that measures each optimization against the plain engine on the same data, alternating engines per round. |

## Running

```sh
npm run bench:search -- --scenario smoke
npm run bench:search -- --scenario realistic-query --n 2000000 --oracle sample
```

`--scenario` takes an id from `SCENARIOS`.
`--n` replaces the scenario's sizes with a comma-separated list.
The other options are `--runs`, `--warmup`, `--oracle full|sample|off`, `--threads`, `--out`, `--keep`, `--profile <queryId>`, and `--budget-ms`, which replaces the scenario's budget.
Shape files go under `os.tmpdir()`. Set `TMPDIR` to a disk path when `/tmp` is in memory.
Each run writes `summary.md` and one JSONL file to `bench/search/results/<timestamp>/`, which git ignores.
The exit code is 1 when any query result differs from the oracle.

```sh
node --experimental-transform-types bench/search/compare.ts --n 16000000 --variants base,bitmaps,adjacency,parallel,all
```

`compare.ts` builds the realistic scenario's data once per variant family, runs every attribute and shape query on each variant in rotating order, and fails when a variant's result differs from the first variant's. `--disk` keeps the shapes in a file instead of memory.

| Variant | Engine |
| --- | --- |
| `base` | The plain engine on one thread. |
| `bitmaps`, `adjacency` | The plain engine with value bitmaps, or with adjacency tables. |
| `parallel`, `all` | `QueryPool`, plain or with bitmaps and adjacency. |
| `popcount` | `base` without the digest in measured runs. |
| `blocks` | `base` with block summaries. |
| `sorted` | `base` with sort permutations. |
| `plan` | `base` with sort permutations, block summaries, and no digest in measured runs. |
| `plan-all` | `all` with sort permutations, block summaries, and no digest in measured runs. |

Before the measured rounds, each query runs once on every variant with the digest, and that run is checked against the first variant's in full.
Measured runs are checked on the count and the page, and on the digest when both carry one.
Besides the scenario's queries, compare runs `A9-or-heavy-deep-page`: the A6 condition, sorted by rent descending, at an offset of half its match count.

The script runs under plain `node --experimental-transform-types`, not tsx.
tsx keeps function names by wrapping closures, and the wrapper took about 13% of the self time in a profile.

Query thresholds for rent, floor area, and layout come from the first `CALIBRATION_IDS` records of the scenario's data, so every size in a doubling series runs the same queries.
The run log prints the thresholds it chose.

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
`hitHash` is absent when the caller turned it off.

### Shape patterns

- `noLink`: no link joins a node whose kind is in `from` with a node whose kind is in `to`.
- `reachAvoiding`: every node whose kind is in `targets` is reachable from node 0 by a path whose inner nodes all have kinds outside `avoid` and outside `targets`. It is false when the unit has no target node.
- `cycle`: the links that do not touch node 0 contain a cycle. A repeated pair counts once.
- `clique`: `size` distinct nodes of kind `of` are pairwise linked. Its cost is exponential in the worst case, on purpose.

### Run options

`runQuery` takes `RunOptions` as a fourth argument.

- `range` limits the query to rows `start` to `end - 1`. `start` is a multiple of 65,536. `count`, `ids` and `hitHash` then cover only those rows, so a caller that splits the rows merges the parts: it adds the counts, combines the digests with `combineHitHashes`, and merges the pages.
- `bitmaps` passes `ValueBitmaps`, one bitset over all rows per value: per layout code, per `DIR8` index with index 8 for unknown, per `TRI_*` value of `corner` and `topFloor`, per feature, and one known-bitset for each of `floor`, `rentYen` and `walkMin`. Word `i` covers rows `32i` to `32i + 31`. Results must equal the results without bitmaps.
- `summaries` passes `BlockSummaries`. A `range` leaf answers a block at once when every known value of the block is outside the range or inside it, and reads the rows otherwise. The minimum and maximum cover known values only.
- `sorts` passes `SortIndexes` and switches to the planned path: the query writes its matches into one bitset over all rows, counts them by popcount, and takes the page from the bitset. With `orderBy`, it either gathers the matches and sorts them, or reads the field's permutation in sort order until the page is full, whichever it estimates as fewer steps.
- `hitHash: false` skips the digest.

A `SortIndex` holds `perm`, every row id ordered by the field's value with ties by id, and the rows with an unknown value after them in id order. `known` is the number of rows with a known value.
A descending read takes runs of equal values from the last to the first and reads each run in id order, so ties stay in id order in both directions.

A `QueryPool` created with `sorts` runs every query on the planned path. Each worker writes its rows' matches into a bitset shared by the pool.
A page that reading the permutation from the start would reach slowly is found instead by splitting the permutation into parts, counting each part's matches on the workers, and reading only the part that holds `offset`.

A `ShapeChunk` may carry `adjOff` and `adj`, a precomputed adjacency table per node, built when the builder option `adjacency` is set.
`adjOff` has one entry per node of the chunk plus one, indexed like `nodeKind`, and the neighbours of node `j` are `adj[adjOff[j]]` to `adj[adjOff[j + 1] - 1]`: local node indices, sorted and without repeats.
A self-link lists the node once in its own list.
Shape patterns must give the same results with and without the table.

Bitmaps belong to the corpus they were built from. A parallel build numbers layout codes in the order its blocks arrive, so two builds of the same records can disagree, and `runQuery` refuses bitmaps whose layout dictionary differs from the corpus's.

### Budget

Each query runs under a wall-clock deadline. Engines check `performance.now()` at least every 65,536 rows or search steps, and throw `BudgetExceeded` once the deadline has passed.
A scenario reports a budget overrun as a result, not as a crash.
