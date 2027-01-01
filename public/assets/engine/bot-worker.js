/* Prefer BughousePlayer's Fairy-Stockfish build. Use Sjeng where threaded WASM
 * is unavailable (for example, static hosts without cross-origin isolation). */
const BUILD_BASE = new URL("fairy-stockfish/", self.location.href);
let engine;
let legacySearch;
let usingSjeng = false;
const startSjeng = async () => {
    importScripts(new URL("sjeng/sjeng.js", self.location.href).href);
    const sjeng = await createSjeng({
        locateFile: file => new URL(`sjeng/${file}`, self.location.href).href,
        print: () => {},
        printErr: () => {},
    });
    sjeng.cwrap("sjeng_init", null, [])();
    legacySearch = sjeng.cwrap("sjeng_search", "string", ["string", "number", "string", "number"]);
    usingSjeng = true;
    self.postMessage({ ready: true });
};
const ready = (async () => {
    if (!self.crossOriginIsolated || typeof SharedArrayBuffer !== "function") {
        await startSjeng();
        return;
    }
    try {
        importScripts(new URL("stockfish.js", BUILD_BASE).href);
        const factory = self.Stockfish;
        if (typeof factory !== "function") throw new Error("Fairy-Stockfish module did not load.");
        engine = await factory({
            locateFile: file => new URL(file, BUILD_BASE).href,
            // The engine is loaded with importScripts(), so Emscripten cannot
            // infer its entry URL for the pthread workers it creates.
            mainScriptUrlOrBlob: new URL("stockfish.js", BUILD_BASE).href,
        });
        const pending = [];
        const waitFor = (pattern, timeout = 15000) => new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("Fairy-Stockfish timed out.")), timeout);
            pending.push({ pattern, resolve, reject, timer });
        });
        const onLine = (line) => {
            const text = String(line);
            for (let i = 0; i < pending.length; i++) {
                if (pending[i].pattern.test(text)) {
                    const p = pending.splice(i, 1)[0];
                    clearTimeout(p.timer);
                    p.resolve(text);
                    return;
                }
            }
        };
        if (typeof engine.addMessageListener === "function") engine.addMessageListener(onLine);
        engine.listener = onLine;
        const origPrint = engine.print;
        engine.print = line => { try { onLine(line); } catch {} if (typeof origPrint === "function") origPrint(line); };
        const origPrintErr = engine.printErr;
        engine.printErr = line => { try { onLine(line); } catch {} if (typeof origPrintErr === "function") origPrintErr(line); };

        const send = cmd => {
            if (typeof engine.postMessage === "function") engine.postMessage(cmd);
            else if (typeof engine.sendCommand === "function") engine.sendCommand(cmd);
            else if (typeof engine.ccall === "function") engine.ccall("command", null, ["string"], [cmd]);
            else throw new Error("Fairy-Stockfish UCI interface unavailable.");
        };

        const uciReady = waitFor(/^uciok\b/);
        send("uci");
        await uciReady;
        send("setoption name UCI_Variant value bughouse");
        send("setoption name Threads value 1");
        send("setoption name Hash value 16");
        const engineReady = waitFor(/^readyok\b/);
        send("isready");
        await engineReady;
        engine._send = send;
        engine._waitFor = waitFor;
        self.postMessage({ ready: true });
    } catch (error) {
        try { await startSjeng(); }
        catch (fallbackError) {
            const detail = fallbackError && fallbackError.message ? fallbackError.message : fallbackError;
            self.postMessage({ error: `Bot engine could not start: ${detail}` });
        }
    }
})();

self.onmessage = async event => {
    if (event.data?.type !== "search") return;
    await ready;
    if (usingSjeng) {
        try {
            const { fen, depth, moves, milliseconds } = event.data;
            const move = legacySearch(fen, depth, moves.join(" "), milliseconds);
            if (!move || !moves.includes(move)) throw new Error("Sjeng returned an unsupported move.");
            self.postMessage({ line: `bestmove ${move}` });
        } catch (error) {
            self.postMessage({ error: String(error && error.message ? error.message : error) });
        }
        return;
    }
    if (!engine?._send) return;
    try {
        const { fen, depth, moves, milliseconds } = event.data;
        const movesList = Array.isArray(moves) ? moves : String(moves || "").split(/\s+/).filter(Boolean);
        const ms = Math.max(1, Math.floor(Number(milliseconds) || 300));
        const depthNum = Number(depth);
        const limit = Number.isFinite(depthNum) && depthNum > 0 ? ` depth ${Math.floor(depthNum)}` : "";
        engine._send("stop");
        engine._send("ucinewgame");
        engine._send("setoption name UCI_Variant value bughouse");
        engine._send(`position fen ${fen}`);
        const bestPromise = engine._waitFor(/^bestmove\b/, 5000);
        engine._send(`go movetime ${ms}${limit}`);
        const line = await bestPromise;
        const move = line.split(/\s+/)[1];
        if (!move || move === "(none)" || !movesList.includes(move)) {
            throw new Error("Fairy-Stockfish returned an unsupported move.");
        }
        self.postMessage({ line: `bestmove ${move}` });
    } catch (error) {
        self.postMessage({ error: String(error && error.message ? error.message : error) });
    }
};
