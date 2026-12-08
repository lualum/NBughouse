# Sjeng Free 11.2 for the browser

Derived from Apple's GPL Sjeng distribution, revision
[`6b3de1f4f307f265b09720f0aa53689248c67a29`](https://github.com/apple-oss-distributions/Chess/tree/6b3de1f4f307f265b09720f0aa53689248c67a29/sjeng).
The complete engine source is included in `src/`, with the browser bridge in
`bridge.c`. License: [GPL-2.0-or-later](COPYING); see [AUTHORS](AUTHORS).

Rebuild from the repository root with Emscripten **4.0.20**:

```sh
EMCC=/path/to/emcc sh scripts/build-sjeng.sh
```

`sjeng.js` and `sjeng.wasm` are generated outputs, committed for offline browser
use. No compiler is needed for normal application builds. The worker loads these
assets relative to its own URL, including deployments under a base path.

The bridge initializes Sjeng in bughouse mode, loads complete position snapshots,
translates FEN pockets and promoted markers, and restricts root moves to the app's
legal moves. Captured pieces leave the board for a teammate; they do not become
the mover's pocket as they would in crazyhouse. Only real pocket contents are
loaded. Every search clears position-dependent caches and history so boards and
games cannot contaminate each other.

Difficulty 1–9 directly controls Sjeng's native `maxdepth` (`sd`) at depths 1–9.
Sjeng Free has no Stockfish-style built-in skill presets. The adapter does not
inject random moves or weaken evaluation. A separate 300 ms search ceiling keeps
boards responsive; the existing timing model controls when moves are played.

Changes to upstream source:

- `sjeng.c`: portable little-endian definitions for WebAssembly.
- `sjeng.c`, `extvars.h`, `utils.c`: piece tables enlarged to hold 64 occupied
  squares in games with transfers from multiple boards.
- `utils.c`: browser searches poll the bridge's monotonic deadline instead of stdin.
- `search.c`: root moves are filtered through the host's legal-move list.
- `extvars.h`, `proof.c`: duplicate global declarations use `extern` for modern C compilers.

The bridge replaces CLI startup. Filesystem opening books, persistent learning,
pondering, and endgame databases are not enabled. The native search and evaluation
otherwise remain intact. Upstream `newbook.c` and `blob2.c` are included as source
but are not compiled into this build.
