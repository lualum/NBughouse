import { BOT_DEPTHS } from "@shared/bots";
import { getAssetPath } from "./app-paths";

export class BotEngine {
    private worker: Worker;
    private waiting?: { matches: (line: string) => boolean; resolve: (line: string) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };
    private ready: Promise<void>;
    private disposed = false;

    constructor() {
        this.worker = new Worker(getAssetPath("engine/bot-worker.js"));
        this.worker.onmessage = event => {
            if (event.data.error) this.fail(new Error(event.data.error));
            const line = event.data.ready ? "worker-ready" : event.data.line;
            if (typeof line === "string" && this.waiting?.matches(line)) {
                const pending = this.waiting;
                this.waiting = undefined;
                clearTimeout(pending.timer);
                pending.resolve(line);
            }
        };
        this.worker.onerror = event => {
            event.preventDefault();
            const detail = event.message || "Worker script failed to load or crashed.";
            this.fail(new Error(`Bot worker failed: ${detail}`));
        };
        this.ready = this.initialize();
    }

    private waitFor(matches: (line: string) => boolean, timeout = 15_000): Promise<string> {
        if (this.disposed) return Promise.reject(new Error("Bot engine stopped."));
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => this.fail(new Error("Fairy-Stockfish timed out.")), timeout);
            this.waiting = { matches, resolve, reject, timer };
        });
    }

    private async initialize(): Promise<void> {
        await this.waitFor(line => line === "worker-ready");
    }

    async load(): Promise<void> { await this.ready; }

    async search(fen: string, level: number, moves: string[], timeBudget = Infinity): Promise<string> {
        await this.ready;
        if (this.disposed) throw new Error("Bot engine stopped.");
        const depth = BOT_DEPTHS[level - 1];
        if (depth === undefined) throw new Error("Invalid Fairy-Stockfish difficulty level.");
        if (!moves.length) throw new Error("Fairy-Stockfish needs at least one legal move.");
        if (moves.length === 1) return moves[0];
        const best = this.waitFor(line => line.startsWith("bestmove "), 5_000);
        // One search at a time, with a short budget to leave room for other boards.
        const milliseconds = Math.max(1, Math.floor(Math.min(300, timeBudget)));
        this.worker.postMessage({ type: "search", fen, depth, moves, milliseconds });
        const move = (await best).split(/\s+/)[1];
        if (!moves.includes(move)) throw new Error("Fairy-Stockfish returned an unsupported move.");
        return move;
    }

    // Searches are bounded inside WASM. The host discards stale results by generation.
    stopSearch(): void {}

    private fail(error: Error): void {
        if (this.waiting) {
            clearTimeout(this.waiting.timer);
            this.waiting.reject(error);
            this.waiting = undefined;
        }
        this.disposed = true;
        this.worker.terminate();
    }

    dispose(): void { this.fail(new Error("Bot engine stopped.")); }
}
