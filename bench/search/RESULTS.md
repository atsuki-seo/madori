# Search benchmark results, 2026-12-20

These are one evening's measurements of the prototype engine in this directory.
They answer three questions: how the plain engine scales to every dwelling in Japan, what each optimization buys, and how the engine compares with DuckDB and SQLite on the same data.

## Setup

- Machine: AMD Ryzen 7 9700X (8 cores, 16 threads), 30 GiB RAM, Node 24.22.3. Shape files lived on a PCIe 4.0 NVMe drive (ADATA LEGEND 860, rated at about 6 GB/s read).
- Data: the `realistic-query` scenario. It is synthetic: unique shapes with a mean of 20 spaces, and 30% of each nullable fact unknown.
- Runs: 2 warmup and 7 measured runs per cell. The comparisons rotate the order of the engines every round. The load average stayed between 1 and 3 unless a section says otherwise.
- Correctness: every run below gave 0 mismatches.
  - The oracle checked the first 1M rows at 4M.
  - The SQL engines' full sets of matching ids matched by digest at 4M.
  - Everywhere else, counts and pages matched.

Raw summaries are in `results/2026-12-20/`, which git ignores, so they exist only on the machine that ran them. The DuckDB and SQLite runner sits there too, as `compare-sql.ts`. It imports DuckDB from outside the repository, so it is not part of the harness.

## The plain engine, one thread

p50 in ms. Every query grew roughly linearly with n: the growth exponents between sizes were between 0.9 and 1.3.

| Query | 4M | 16M | 65M |
| --- | --- | --- | --- |
| A1 broad attributes | 89 | 348 | 1,404 |
| A4 no match | 14 | 53 | 217 |
| A6 or-heavy | 75 | 340 | 1,235 |
| A8 deep page | 715 | 4,097 | 20,716 |
| S1 toilet off living space | 350 | 1,520 | 7,383 |
| S2 rooms without passing the kitchen | 1,521 | 6,821 | 28,932 |
| S3 loop | 1,515 | 6,399 | 27,083 |

Building the 65M corpus took 341 s on 12 threads. It holds 2.0 GiB of columns and 7.8 GiB of shapes on disk.

## Optimizations

Speedup over the plain engine. At 16M everything was in memory. At 65M the shapes were on disk.

| Query | Bitmaps, 16M | Adjacency, 16M | Pool of 16 threads, 16M | All three, 16M | All three, 65M |
| --- | --- | --- | --- | --- | --- |
| A1 broad attributes | 1.4x | 1.0x | 7.4x | 10.5x (35 ms) | 14.4x (100 ms) |
| A6 or-heavy | 1.7x | 1.0x | 9.1x | 15.6x (19 ms) | 16.0x (76 ms) |
| A8 deep page | 1.0x | 1.0x | 0.4x | 0.4x | 1.0x |
| S1 toilet off living space | 1.0x | 1.6x | 7.8x | 12.5x (109 ms) | 2.1x (3,382 ms) |
| S2 rooms without passing the kitchen | 1.0x | 1.4x | 9.4x | 12.9x (478 ms) | 6.4x (4,023 ms) |
| S3 loop | 1.0x | 2.9x | 9.8x | 26.1x (227 ms) | 7.2x (3,410 ms) |
| C1 broad attributes and a shape | 1.3x | 1.0x | 8.7x | 13.8x (32 ms) | 0.6x (2,912 ms) |

- **The pool:** it gives 7x to 10x on 16 threads over 8 physical cores. It made deep pages slower because every part returned its whole page prefix. The pool now runs a page deeper than 65,536 ids on one worker, which is why A8 shows 1.0x at 65M.
- **Bitmaps:** they help only the leaves they replace, so the gain shows on queries heavy in layout, feature and dir8 conditions. At 65M they take 3.7 GiB, because the synthetic data has about 300 layout codes and each code gets its own bitmap.
- **Adjacency:** it speeds shape patterns that walk the graph (cycle, reachability). It does little for `noLink`, which the Bloom mask mostly answers.
- **Shape queries at 65M (inferred):** they gained far less than at 16M. With adjacency the shape file is 18.4 GiB, more than the free page cache. Reading it in 3.4 s is about 5.6 GB/s, close to the drive's rated speed, so we infer the disk is the limit. No profile was taken. The load average rose to 11 by the end of this run, which fits threads waiting on I/O.

## Against DuckDB and SQLite

p50 in ms at 65M. "Ours, 16 threads" is the pool with bitmaps. DuckDB was in memory, with ENUM columns and data-chunk loading. SQLite was in memory, with six indexes chosen for these queries and ANALYZE.

| Query | Ours, 1 thread | DuckDB, 1 thread | Ours, 16 threads | DuckDB, 16 threads | SQLite |
| --- | --- | --- | --- | --- | --- |
| A1 broad attributes | 1,440 | 636 | 101 | 82 | 1,100 |
| A2 selective, 0 matches | 561 | 374 | 51 | 37 | 3,230 |
| A3 all match | 730 | 34 | 87 | 5.6 | 243 |
| A4 no match | 224 | 1.4 | 26 | 1.0 | 0.03 |
| A5 half | 667 | 168 | 67 | 29 | 362 |
| A6 or-heavy | 1,220 | 1,240 | 84 | 138 | 4,640 |
| A7a not corner | 482 | 189 | 37 | 41 | 785 |
| A7b not corner or unknown | 791 | 379 | 72 | 78 | 886 |
| A8 deep page | 20,500 | 3,850 | 20,450 | 821 | 376 |

Loading took 24 s for DuckDB (6.0 GiB) and 432 s for SQLite (9.8 GiB). Building our bitmaps took 3.6 s (3.7 GiB).

- **Scans with 16 threads:** ours stays within 0.6x to 1.6x of DuckDB. Ours is faster on the or-heavy and unknown-heavy queries (A6, A7a, A7b), and DuckDB on plain scans.
- **Counting, empty results, and deep pages:** DuckDB and SQLite answer A3, A4 and A8 orders of magnitude faster. They skip blocks and stop sorting early. Ours scans every row and hashes every match.
- **SQLite:** with a matching index it is the fastest engine. Without one it is 10x to 60x slower than ours on 16 threads.
- **Shape queries:** none of the SQL engines ran them. They need recursive SQL, or a precomputed fact per pattern.

## What these numbers do not show

- The data is synthetic. Kitchens are almost always of kind `k`, so layout codes skew to nK and nR. A2 matched no row at any size.
- The page cache was warm. The 65M shape files were read while partly cached, and a cold run was not measured.
- The provisional targets are not met at 65M:
  - Of the attribute queries with a target, only A7a is under 50 ms.
  - No shape query is under 1 s.
- The engine hashes every matching id, because the harness checks results. A production path would not pay that cost, so ours carries it in the comparison and the SQL engines do not.

## The levers these numbers point to

- **Block skipping:** keep the minimum and maximum of each column per block. An empty or narrow range query then skips most blocks, which is what DuckDB does for A4.
- **A sort index for the common sort keys:** it would let deep pages and top-k stop early, which is what SQLite does for A8.
- **Precomputed shape facts:** store the facts that queries ask often, such as loop or rooms reachable without the kitchen, as columns. Keep adjacency for ad hoc patterns, and keep it compact enough to stay in memory.
