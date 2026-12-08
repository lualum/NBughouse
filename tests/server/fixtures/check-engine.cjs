const fs = require("node:fs");
const path = require("node:path");
const engineDir = path.resolve(__dirname, "../../../public/assets/engine/sjeng");
const createEngine = require(path.join(engineDir, "sjeng.js"));
const cases = JSON.parse(fs.readFileSync(0, "utf8"));

(async () => {
    const engine = await createEngine({
        wasmBinary: fs.readFileSync(path.join(engineDir, "sjeng.wasm")),
        print: () => {}, printErr: () => {},
    });
    engine.cwrap("sjeng_init", null, [])();
    const search = engine.cwrap("sjeng_search", "string", ["string", "number", "string", "number"]);
    const results = cases.map(entry => search(entry.fen, entry.depth, entry.moves.join(" "), entry.movetime ?? 100));
    console.log(JSON.stringify(results));
})().catch(error => { console.error(error); process.exitCode = 1; });
