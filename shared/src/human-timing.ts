/** Clock-transformer distributions; neural inference runs asynchronously in a worker. */
export interface TimingFeatures { squares: number[]; extra: number[] }
export interface TimingDistribution { probability: number[]; quantiles: number[][] }
export interface TimingSample { mode: "immediate" | "thinking" | "sitting"; seconds: number }
export interface TimingPredictor {
    sample(features: TimingFeatures, speed: number, random: () => number,
        elapsed: number, deadline: number): TimingSample | undefined;
    hasPrediction?(features: TimingFeatures): boolean;
    prepare?(features: TimingFeatures): Promise<void>;
}

function cdf(values: number[], time: number, inclusive = true): number {
    let sum = 0;
    for (let i = 0; i < values.length - 1; i++) {
        const low = values[i], high = values[i + 1];
        sum += high > low ? Math.min(1, Math.max(0, (time - low) / (high - low)))
            : Number(inclusive ? time >= high : time > high);
    }
    return sum / (values.length - 1);
}

export class HumanTimingModel implements TimingPredictor {
    readonly percentiles: Float64Array;
    readonly multipliers: Float64Array;
    readonly modelSHA256: string;
    private counts: Float64Array;
    private quantiles: number[][];
    private predictions = new WeakMap<TimingFeatures, number[]>();
    private pending = new WeakMap<TimingFeatures, Promise<void>>();
    private disposed = false;

    constructor(buffer: ArrayBuffer, private predict?: (features: TimingFeatures) => Promise<readonly number[]>,
        private release?: () => void) {
        const data = new DataView(buffer);
        if (buffer.byteLength < 52 || data.getUint32(0, true) !== 0x32544842 || data.getUint32(4, true) !== 2)
            throw new Error("Unsupported clock-transformer metadata.");
        const buckets = data.getUint32(8, true), samples = data.getUint32(12, true);
        if (buckets !== 30 || samples < 2 || samples > 4096 ||
            data.getUint32(16, true) !== 18 + buckets + buckets * samples ||
            buffer.byteLength !== 52 + data.getUint32(16, true) * 4)
            throw new Error("Invalid clock-transformer metadata layout.");
        this.modelSHA256 = Array.from(new Uint8Array(buffer, 20, 32), v => v.toString(16).padStart(2, "0")).join("");
        let offset = 52;
        const take = (count: number) => {
            const values = new Float64Array(count);
            for (let i = 0; i < count; i++, offset += 4) {
                values[i] = data.getFloat32(offset, true);
                if (!Number.isFinite(values[i])) throw new Error("Invalid clock-transformer metadata.");
            }
            return values;
        };
        this.percentiles = take(9);
        this.multipliers = take(9);
        this.counts = take(buckets);
        this.quantiles = Array.from({ length: buckets }, () => Array.from(take(samples)));
        if (this.multipliers.some(v => v <= 0) || this.counts.some(v => v < 0) || !this.counts.some(v => v > 0) ||
            this.quantiles.some(row => row.some((v, i) => v < 0 || (i > 0 && v < row[i - 1]))))
            throw new Error("Invalid learned clock distributions.");
    }

    hasPrediction(features: TimingFeatures): boolean { return this.predictions.has(features); }

    async prepare(features: TimingFeatures): Promise<void> {
        if (this.disposed) throw new Error("Clock transformer stopped.");
        if (this.hasPrediction(features)) return;
        const pending = this.pending.get(features);
        if (pending) return pending;
        if (!this.predict) throw new Error("Clock-transformer inference backend is unavailable.");
        if (features.squares.length !== 128 || features.extra.length !== 251 ||
            features.squares.some(v => !Number.isInteger(v) || v < 0 || v > 12) ||
            features.extra.some(v => !Number.isFinite(v))) throw new Error("Invalid timing features.");
        const work = (async () => {
            const logits = Array.from(await this.predict!(features));
            if (this.disposed) throw new Error("Clock transformer stopped.");
            if (logits.length !== this.counts.length || logits.some(v => !Number.isFinite(v)))
                throw new Error("Invalid clock-transformer prediction.");
            const remaining = Math.expm1(features.extra[149]);
            const allowed = logits.map((_, i) => this.counts[i] > 0 && this.quantiles[i][0] <= remaining);
            if (!allowed.some(Boolean)) throw new Error("No learned timing support within the game clock.");
            const max = Math.max(...logits.filter((_, i) => allowed[i]));
            const probability = logits.map((v, i) => allowed[i] ? Math.exp(v - max) : 0);
            const total = probability.reduce((a, b) => a + b, 0);
            this.predictions.set(features, probability.map(v => v / total));
        })();
        this.pending.set(features, work);
        try { await work; } finally { this.pending.delete(features); }
    }

    distribution(features: TimingFeatures, speed: number): TimingDistribution {
        if (!Number.isInteger(speed) || speed < 1 || speed > 9) throw new Error("Invalid timing speed.");
        const probability = this.predictions.get(features);
        if (!probability || this.disposed) throw new Error("Clock-transformer prediction is not ready.");
        return { probability: [...probability],
            quantiles: this.quantiles.map(row => row.map(v => v * this.multipliers[speed - 1])) };
    }

    sample(features: TimingFeatures, speed: number, random: () => number,
        elapsed: number, deadline: number): TimingSample | undefined {
        if (!Number.isFinite(elapsed) || elapsed < 0 || !Number.isFinite(deadline) || deadline <= elapsed) return;
        const { probability, quantiles } = this.distribution(features, speed);
        const low = quantiles.map(row => elapsed > 0 ? cdf(row, elapsed) : 0);
        const high = quantiles.map(row => cdf(row, deadline, false));
        const mass = probability.map((p, i) => p * Math.max(0, high[i] - low[i]));
        const total = mass.reduce((a, b) => a + b, 0);
        if (!(total > 0)) return;
        const uniform = () => {
            const value = random();
            if (!Number.isFinite(value)) throw new Error("Invalid timing random sample.");
            return Math.min(1 - Number.EPSILON, Math.max(Number.EPSILON, value));
        };
        let draw = uniform() * total, bucket = mass.length - 1;
        for (let i = 0; i < mass.length; i++) { draw -= mass[i]; if (draw < 0) { bucket = i; break; } }
        const u = Math.min(1 - Number.EPSILON, low[bucket] + uniform() * (high[bucket] - low[bucket]));
        const row = quantiles[bucket], position = u * (row.length - 1), index = Math.floor(position);
        const time = row[index] + (row[index + 1] - row[index]) * (position - index);
        return { mode: "thinking", seconds: Math.max(0, time - elapsed) };
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.predictions = new WeakMap();
        this.pending = new WeakMap();
        this.release?.();
    }
}
