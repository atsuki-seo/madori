# Choosing a search architecture, 2026-12-21

This note compares four kinds of engine for searching 65M madori units on one machine, and recommends one.
It builds on [RESULTS.md](RESULTS.md), which measured the prototype engine and DuckDB and SQLite on attribute queries.

## Criteria

1. **Free-form shape queries.** A new shape query can be added without rebuilding the corpus.
2. **Unknown stays unknown.** Every layer keeps Kleene three-valued logic.
3. **Practical speed at 65M** for attribute-only, shape-only, combined, and deep-page queries.
4. **Low effort** to build and to operate.

## Candidates

A desk survey covered columnar engines (DuckDB, chDB, DataFusion, Polars), row stores (SQLite, PostgreSQL, PGlite), graph databases (Kùzu and its forks, Memgraph, Neo4j, FalkorDB, Apache AGE, DuckPGQ), search engines (OpenSearch, Tantivy), and a custom engine.
We kept one of each kind:

- **Custom:** the engine in this directory.
- **Columnar:** DuckDB 2.0 (`@duckdb/node-api` 2.0.1-r.1).
- **Graph:** LadybugDB 0.24.0, the maintained fork of Kùzu. Kùzu itself was archived on 2025-10-10.
- **Row:** SQLite, through `node:sqlite`. Its numbers come from RESULTS.md.

The others were dropped:

- Memgraph and FalkorDB hold the whole graph in memory, which would be about 280 GB here.
- OpenSearch and Tantivy have no three-valued logic.
- Neo4j, AGE and PostgreSQL each need a server.
- DataFusion has no maintained Node binding.

A shape query can run in three ways:

- **In the database:** recursive SQL, list functions, or Cypher.
- **As a precomputed fact:** a column computed from the stored graph.
- **Filter, then verify:** the database narrows by attributes, and our matcher checks the shapes.

## Results

Every run gave 0 mismatches.

- The custom engine at 65M checked count, page and the full hit digest across variants.
- DuckDB and LadybugDB matched the custom engine's digests at every size, and `oracle.ts` at 1M.
- Both SQL engines kept NULL semantics. Queries with unknown values in negated conditions gave the same sets as ours.

### The custom engine at 65M (measured)

p50 in ms. 2 warmup and 7 measured rounds, 16 pool threads, engine order rotated each round.

- **`all`** is the best configuration in RESULTS.md, with adjacency shapes on disk.
- **`compact`** keeps adjacency-only shapes in memory, at 104 B per unit.
- **`full`** adds three things to `compact`:
  - sort permutations, block summaries and popcount counts;
  - shape facts promoted before the timed runs;
  - no hit digest in the timed runs.

| Query | `all` | `compact` | `full` |
| --- | --- | --- | --- |
| A1 broad attributes | 130 | 133 | 138 |
| A3 all match | 140 | 160 | 2.2 |
| A4 no match | 33 | 31 | 1.3 |
| A6 or-heavy | 97 | 107 | 63 |
| A7b not corner or unknown | 88 | 105 | 3.1 |
| A8 deep page, offset 32.5M | 21,687 | 21,128 | 26 |
| A9 or-heavy deep page | 5,392 | 5,270 | 74 |
| S1 toilet off living space | 3,524 | 605 | 1.6 |
| S2 rooms without passing the kitchen | 4,416 | 2,501 | 1.6 |
| S3 loop | 3,668 | 1,285 | 1.6 |
| S4 three western rooms all adjacent | 4,013 | 1,772 | 5.8 |
| C1 broad attributes and S1 | 3,275 | 155 | 129 |

**Adding a new shape fact:** it takes one pass over the in-memory graph:

| Shape | Time |
| --- | --- |
| S1 | 0.54 s |
| S3 | 1.0 s |
| S4 | 1.7 s |
| S2 | 2.2 s |

Each fact is 16 MB (T and U bitsets). Nothing else is rebuilt.

**Building the corpus:** 360 s from synthetic records.

**Memory:**

| Part | GiB |
| --- | --- |
| Columns | 2.0 |
| Compact shapes | 6.3 |
| Bitmaps | 3.7 |
| Sort permutations | 1.2 |
| Total | about 13 |

### DuckDB at 4M (measured)

p50 in ms, 16 threads, interleaved with our pool in the same process.
The last column is the DuckDB time with our matcher's share in parentheses.

| Query | Ours, adjacency in memory | In SQL | Precomputed column | Filter, then verify (matcher) |
| --- | --- | --- | --- | --- |
| S1 | 35 | 668 | 5.7 | 75 (34) |
| S2 | 135 | 3,914 | 3.8 | 179 (133) |
| S3 | 60 | 4,741 | 7.5 | 103 (58) |
| S5 | 88 | 818 | 1.4 | 130 (85) |
| C1 | 13 | 28 | 6.0 | 5.5 |

- **In SQL:** shapes are lists of node kinds and 64-bit adjacency masks.
  - S2 and S3 are recursive CTEs run to a fixed point. S4 and S5 are self-joins over unnested nodes.
  - The masks cap a unit at 64 nodes. The adversarial data has up to 1,000.
  - A profile showed the recursion's intermediate rows at 2.7 GiB at 1M. That scales to about 175 GiB at 65M (inferred), so this approach does not fit the machine.
- **Filter, then verify:** moving ids across the boundary costs about 10 ns per id on the JavaScript main thread, about 42 ms for 4M ids.

### LadybugDB at 1M and 4M (measured)

p50 in ms, 16 threads, interleaved with our pool.
Units, spaces and links are node and relationship tables.

| Query | Ours, 4M | LadybugDB, 1M | LadybugDB, 4M |
| --- | --- | --- | --- |
| A1 | 12 | 63 | 69 |
| A8 deep page | 23 | 188 | 1,211 |
| S1 | 110 | 731 | 2,567 |
| S2 | 157 | 97,021 | not run |
| S3 | 55 | failed, buffer pool exhausted | not run |
| S5 | 90 | 8,508 | 28,225 |

- Reachability runs one breadth-first search per start node, on about one core.
- A 4M run reached 18 GiB of RSS and pushed the machine into swap, so S2 and S3 were not run at 4M.
- At 65M, the database would take about 105 GiB and S2 about 1.7 hours (inferred from the 1M-to-4M growth).
- Facts stored as node properties answer shapes in 8 to 19 ms. That reduces the graph database to an attribute store, where it is 5x to 100x slower than ours.

### Ingest from resolved documents (measured)

`core` build runs at 0.76 ms per unit for 8 spaces and 2.79 ms for 40 spaces, on one core.
Rebuilding 65M units from documents would take 2 to 3 hours on 16 threads, assuming linear scaling (not measured).
So shape facts must come from the stored graph, not from the documents.

## Comparison

Speeds are p50 at 65M. "Measured" numbers come from the runs above. The others are inferred.

| | Custom (`full`) | DuckDB, with our matcher | DuckDB, SQL only | LadybugDB | SQLite |
| --- | --- | --- | --- | --- | --- |
| Attribute-only | 1.3 to 138 ms, measured | 1.0 to 138 ms, measured | same | 2 s or more for A6, inferred | 0.03 ms to 4.6 s, depending on indexes, measured |
| Shape, promoted fact | 1.5 to 6 ms, measured | 25 to 200 ms, inferred | — | 0.1 to 0.3 s, inferred | not tried |
| Shape, new and free-form | 0.6 to 2.5 s, measured | about 4 s, inferred | 60 to 80 s and over memory, inferred | 45 s to hours, inferred | not run |
| Combined (C1) | 129 ms, measured | about 100 ms, inferred | — | — | — |
| Deep page (A8) | 26 ms, measured | 821 ms, measured | 821 ms, measured | 20 s or more, inferred | 376 ms with an index, measured |
| New shape without rebuild | Yes. First query 0.6 to 2.5 s, promotion 0.5 to 2.2 s | Yes. The same matcher, plus about 1 s for UPDATE | Yes, while it fits in memory | Yes, but too slow | No shape support |
| Three-valued logic | One implementation, checked against the oracle | Two implementations, both Kleene | Kleene | Kleene | Kleene |
| Runtime dependencies | 0 | 97 MB native | 97 MB native | 34 MB native, plus Arrow | 0 |
| Processes | 1 | 1 | 1 | 1 | 1 |
| Memory | about 13 GiB | 6 GiB, plus 6 to 18 GiB of shapes | over 30 GiB | about 105 GiB on disk | 9.8 GiB |
| Code we own | about 2,900 lines | the same matcher, plus glue | SQL per shape | Cypher per shape | indexes per query |

## Recommendation

Use the custom engine in its `full` configuration, and treat precomputed shape facts as a cache, not a schema.

- **The trade-off the side chat feared does not materialize.**
  - A precomputed fact costs freedom only when computing it needs a rebuild.
  - Here it needs one pass over the stored graph, 0.5 to 2.2 s at 65M.
  - Until a pattern is promoted, the matcher answers it directly in 0.6 to 2.5 s.
  - Only a shape that needs data the graph does not keep, such as room areas, needs a rebuild from documents.
- **DuckDB wins nothing that the custom engine lacks.**
  - It tied on attributes and lost on deep pages.
  - Its fastest shape path was the same precomputed fact, computed by our matcher.
  - Using it would mean a second engine and a second copy of the rows.
  - It would also add a boundary that costs 10 ns per id.
- **Graph databases do not scale to 65M small graphs.** Each reachability query becomes one traversal per unit.

## What this does not show

- **The data is synthetic.** Every unit has a unique shape. Real buildings repeat floor plans. At 4M, repeated shapes only halved the free-form shape time, because each worker memoizes on its own.
- **No cold-cache run.** Dropping the page cache needs root, so the start-up time is not measured.
- **No concurrency run.** Each query takes all 16 threads.
- **A1 still misses the provisional 50 ms target,** at 130 to 138 ms. The free-form S2 misses 1 s, at 2.5 s.
- **Load:** the 65M run started at a load average of 2.3 and ended at 21. The run itself kept 48 pool threads open. Engine order rotated every round, so the ratios are fair. The absolute times carry that noise.
- **Ingest:** the per-document ingest time is measured, but the 2-to-3-hour rebuild is extrapolated.

Raw summaries are in `results/2026-12-21/`, which git ignores.
The DuckDB and LadybugDB runners sit there too, because they import packages from outside the repository.
