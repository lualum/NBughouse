import { HumanTimingModel, type TimingFeatures } from "@shared/human-timing";
import { getAssetPath } from "./app-paths";
import type { TimingPredictor } from "@shared/human-timing";

export interface LoadedBotTimingModel extends TimingPredictor {
    prepare(features: TimingFeatures): Promise<void>;
    dispose(): void;
}

/** One timing worker, independent of the Sjeng search worker. */
export async function loadBotTimingModel(signal?: AbortSignal): Promise<LoadedBotTimingModel> {
    const response = await fetch(getAssetPath("engine/human-timing.bin"), { signal });
    if (!response.ok) throw new Error("Clock-transformer metadata could not load.");
    const metadata = await response.arrayBuffer();
    if (signal?.aborted) throw new Error("Clock-transformer loading cancelled.");
    // Existing deployments keep their trained v1 checkpoint until a validated
    // transformer is installed. Invalid v2 assets never fall back to another model.
    if (metadata.byteLength >= 4 && new DataView(metadata).getUint32(0, true) === 0x31544842) {
        const { LegacyHumanTimingModel } = await import("@shared/legacy-human-timing");
        return new LegacyHumanTimingModel(metadata);
    }
    const worker = new Worker(new URL("./bot-timing-worker.ts", import.meta.url), { type: "module" });
    const pending = new Map<number, { resolve: (value: number[]) => void; reject: (error: Error) => void;
        timer: ReturnType<typeof setTimeout> }>();
    let serial = 0, disposed = false;
    const release = () => {
        if (disposed) return;
        disposed = true;
        signal?.removeEventListener("abort", release);
        worker.terminate();
        for (const request of pending.values()) {
            clearTimeout(request.timer);
            request.reject(new Error("Clock transformer stopped."));
        }
        pending.clear();
    };
    signal?.addEventListener("abort", release, { once: true });
    worker.onmessage = event => {
        const request = pending.get(event.data.id);
        if (!request) return;
        pending.delete(event.data.id);
        clearTimeout(request.timer);
        if (event.data.error) request.reject(new Error(event.data.error));
        else request.resolve(event.data.logits ?? []);
    };
    worker.onerror = release;
    const request = (payload: { modelURL?: string; sha256?: string; features?: TimingFeatures }) => new Promise<number[]>((resolve, reject) => {
        if (disposed) { reject(new Error("Clock transformer stopped.")); return; }
        const id = ++serial;
        const timer = setTimeout(() => { release(); }, 120_000);
        pending.set(id, { resolve, reject, timer });
        worker.postMessage({ ...payload, id });
    });
    try {
        const model = new HumanTimingModel(metadata, features => request({ features }), release);
        await request({ modelURL: new URL(getAssetPath("engine/clock-transformer.onnx"), globalThis.location.href).href,
            sha256: model.modelSHA256 });
        return model;
    } catch (error) { release(); throw error; }
}
