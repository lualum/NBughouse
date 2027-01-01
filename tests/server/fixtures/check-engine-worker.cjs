// Exercise the app worker's URL resolution and UCI adapter without browser threads.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.resolve(__dirname, "../../../public/assets/engine");
const workerUrl = new URL("https://example.test/project/assets/engine/bot-worker.js");
const requests = [];
const input = JSON.parse(fs.readFileSync(0, "utf8"));
let mainScriptUrl;
const timer = setTimeout(() => { console.error("Engine worker timed out"); process.exit(1); }, 10000);
let context;
const localPath = url => {
    const relative = new URL(url, workerUrl).pathname.replace("/project/assets/engine/", "");
    return path.join(root, relative);
};
context = vm.createContext({
    console, URL, WebAssembly, TextDecoder, TextEncoder, performance, setTimeout, clearTimeout,
    crossOriginIsolated: input.crossOriginIsolated ?? true,
    location: { href: workerUrl.href },
    fetch: async url => {
        requests.push(String(url));
        return new Response(fs.readFileSync(localPath(url)), { headers: { "Content-Type": "application/wasm" } });
    },
    importScripts: url => {
        if (new URL(url).pathname.endsWith("/stockfish.js")) {
            context.Stockfish = async options => {
                mainScriptUrl = options.mainScriptUrlOrBlob;
                await context.fetch(options.locateFile("stockfish.wasm"));
                let listener;
                return {
                    addMessageListener: callback => { listener = callback; },
                    postMessage: command => {
                        if (command === "uci") listener("uciok");
                        else if (command === "isready") listener("readyok");
                        else if (command.startsWith("go ")) listener(`bestmove ${input.moves[0]}`);
                    },
                };
            };
        } else vm.runInContext(fs.readFileSync(localPath(url), "utf8"), context);
    },
    postMessage: message => {
        if (message.error) { console.error(message.error); process.exitCode = 1; clearTimeout(timer); }
        else if (message.ready) context.onmessage({ data: { type: "search", ...input } });
        else if (message.line) { console.log(JSON.stringify({ ...message, requests, mainScriptUrl })); clearTimeout(timer); }
    },
});
context.self = context;
vm.runInContext(fs.readFileSync(path.join(root, "bot-worker.js"), "utf8"), context);
