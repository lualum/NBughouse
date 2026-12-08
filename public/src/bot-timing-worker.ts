/// <reference lib="webworker" />
import * as ort from "onnxruntime-web/wasm";
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import wasmModuleUrl from "onnxruntime-web/ort-wasm-simd-threaded.mjs?url";
import type { TimingFeatures } from "@shared/human-timing";

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = {
    wasm: new URL(wasmUrl, globalThis.location.href).href,
    mjs: new URL(wasmModuleUrl, globalThis.location.href).href,
};
let session: ort.InferenceSession | undefined;
let queue = Promise.resolve();
const scope = globalThis as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = (event: MessageEvent<{ id: number; modelURL?: string; sha256?: string; features?: TimingFeatures }>) => {
    const { id, modelURL, sha256, features } = event.data;
    queue = queue.then(async () => {
        try {
            if (modelURL) {
                const response = await fetch(modelURL);
                if (!response.ok) throw new Error("Clock-transformer weights could not load.");
                const bytes = await response.arrayBuffer();
                const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
                    v => v.toString(16).padStart(2, "0")).join("");
                if (digest !== sha256) throw new Error("Clock-transformer weights do not match their timing metadata. Reload and try again.");
                session = await ort.InferenceSession.create(bytes, { executionProviders: ["wasm"] });
                scope.postMessage({ id, ready: true });
            } else {
                if (!session || !features) throw new Error("Clock transformer is not ready.");
                const result = await session.run({
                    squares: new ort.Tensor("int64", BigInt64Array.from(features.squares, BigInt), [1, 128]),
                    extra: new ort.Tensor("float32", Float32Array.from(features.extra), [1, 251]),
                });
                scope.postMessage({ id, logits: Array.from(result.logits.data as Float32Array) });
                for (const tensor of Object.values(result)) tensor.dispose();
            }
        } catch (error) {
            scope.postMessage({ id, error: error instanceof Error ? error.message : "Clock transformer failed." });
        }
    });
};
