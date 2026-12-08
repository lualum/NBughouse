/* Host-owned adapter for the bundled Sjeng Free WASM engine. */
importScripts("sjeng/sjeng.js");
let search;
const ready = createSjeng({
    locateFile: file => new URL(`sjeng/${file}`, self.location.href).href,
    print: () => {},
    printErr: () => {},
}).then(engine => {
    engine.cwrap("sjeng_init", null, [])();
    search = engine.cwrap("sjeng_search", "string", ["string", "number", "string", "number"]);
    self.postMessage({ ready: true });
}).catch(error => self.postMessage({ error: `Sjeng could not start: ${error}` }));
self.onmessage = async event => {
    if (event.data?.type !== "search") return;
    await ready;
    if (!search) return;
    try {
        const { fen, depth, moves, milliseconds } = event.data;
        const move = search(fen, depth, moves.join(" "), milliseconds);
        if (!move || !moves.includes(move)) throw new Error("Sjeng returned an unsupported move.");
        self.postMessage({ line: `bestmove ${move}` });
    } catch (error) {
        self.postMessage({ error: String(error) });
    }
};
