/** Read existing v1 checkpoints during the staged transformer rollout. */
export interface TimingFeatures { squares: number[]; extra: number[] }
export interface TimingDistribution { probability: number[]; mu: number[]; sigma: number[] }
export interface TimingSample { mode: "immediate" | "thinking" | "sitting"; seconds: number }

const softplus = (x: number) => Math.max(0, x) + Math.log1p(Math.exp(-Math.abs(x)));
const sigmoid = (x: number) => Math.exp(-softplus(-x));

/** Standard-normal CDF; absolute approximation error below 8e-8. */
function normalCDF(x: number): number {
    if (x === -Infinity) return 0;
    if (x === Infinity) return 1;
    const z = Math.abs(x), t = 1 / (1 + 0.2316419 * z);
    const tail = Math.exp(-z*z/2) / Math.sqrt(2*Math.PI) * t *
        (0.319381530 + t*(-0.356563782 + t*(1.781477937 + t*(-1.821255978 + t*1.330274429))));
    return x >= 0 ? 1-tail : tail;
}
function normalQuantile(p: number): number {
    let low = -10, high = 10;
    for (let i=0; i<56; i++) {
        const mid = (low+high)/2;
        if (normalCDF(mid) < p) low = mid; else high = mid;
    }
    return (low+high)/2;
}

export class LegacyHumanTimingModel {
    readonly percentiles: Float64Array;
    readonly multipliers: Float64Array;
    private mean: Float64Array;
    private scale: Float64Array;
    private embedding: Float64Array;
    private layers: { weight: Float64Array; bias: Float64Array; input: number }[];

    hasPrediction(_features: TimingFeatures): boolean { return true; }
    async prepare(_features: TimingFeatures): Promise<void> {}
    dispose(): void {}

    constructor(buffer: ArrayBuffer) {
        const data = new DataView(buffer);
        if (buffer.byteLength < 16 || data.getUint32(0,true) !== 0x31544842 ||
            data.getUint32(4,true) !== 1 || data.getUint32(8,true) !== 251 ||
            buffer.byteLength !== 16+data.getUint32(12,true)*4)
            throw new Error("Unsupported bot timing weights.");
        let offset = 16;
        const take = (count: number) => {
            if (offset+count*4 > buffer.byteLength) throw new Error("Truncated bot timing weights.");
            const result = new Float64Array(count);
            for (let i=0; i<count; i++) {
                result[i] = data.getFloat32(offset,true); offset += 4;
                if (!Number.isFinite(result[i])) throw new Error("Invalid bot timing weights.");
            }
            return result;
        };
        this.percentiles = take(9); this.multipliers = take(9);
        this.mean = take(251); this.scale = take(251); this.embedding = take(13*3);
        this.layers = [[635,96],[96,48],[48,12]].map(([input,output]) =>
            ({ input, weight: take(input*output), bias: take(output) }));
        if (offset !== buffer.byteLength || this.scale.some(x => x <= 0) || this.multipliers.some(x => x <= 0))
            throw new Error("Invalid bot timing weight layout.");
    }

    distribution(features: TimingFeatures, speed: number): TimingDistribution {
        if (!Number.isInteger(speed) || speed < 1 || speed > 9 || features.squares.length !== 128 || features.extra.length !== 251)
            throw new Error("Invalid bot timing input.");
        let x = new Float64Array(635);
        for (let i=0; i<128; i++) {
            const token = features.squares[i];
            if (!Number.isInteger(token) || token < 0 || token > 12) throw new Error("Invalid timing square.");
            x.set(this.embedding.subarray(token*3,token*3+3),i*3);
        }
        for (let i=0; i<251; i++) {
            if (!Number.isFinite(features.extra[i])) throw new Error("Invalid timing feature.");
            x[384+i] = (features.extra[i]-this.mean[i])/this.scale[i];
        }
        for (const [index, layer] of this.layers.entries()) {
            const next = new Float64Array(layer.bias.length);
            for (let out=0; out<next.length; out++) {
                let value = layer.bias[out];
                for (let i=0; i<layer.input; i++) value += layer.weight[out*layer.input+i]*x[i];
                next[out] = index < 2 ? value*sigmoid(value) : value;
            }
            x = next;
        }
        const max = Math.max(...x.subarray(0,4));
        const probability = Array.from(x.subarray(0,4), value => Math.exp(value-max));
        const sum = probability.reduce((a,b) => a+b,0);
        for (let i=0; i<4; i++) probability[i] /= sum;
        const mu = [x[4]];
        for (let i=0; i<3; i++) mu.push(mu[i]+softplus(x[5+i])+0.05);
        mu[2] += Math.log(this.multipliers[speed-1]);
        return { probability, mu, sigma: Array.from(x.subarray(8,12), value => .001+2.499*sigmoid(value)) };
    }

    /** Conditional sampling avoids a fixed-delay spike at the clock deadline. */
    sample(features: TimingFeatures, speed: number, random: () => number,
        elapsed: number, deadline: number, mode: "all" | "move" | "sit" = "all"): TimingSample | undefined {
        if (!(elapsed >= 0) || !Number.isFinite(elapsed) || !(deadline > elapsed) || !Number.isFinite(deadline)) return;
        const { probability, mu, sigma } = this.distribution(features,speed);
        const low = mu.map((m,i) => elapsed > 0 ? normalCDF((Math.log(elapsed)-m)/sigma[i]) : 0);
        const high = mu.map((m,i) => normalCDF((Math.log(deadline)-m)/sigma[i]));
        const mass = probability.map((p,i) => (mode === "all" || (mode === "sit") === (i === 3))
            ? p*Math.max(0,high[i]-low[i]) : 0);
        const total = mass.reduce((a,b) => a+b,0);
        if (total <= 1e-15) return;
        const uniform = () => Math.min(1-Number.EPSILON,Math.max(Number.EPSILON,random()));
        let draw = uniform()*total, component = 3;
        for (let i=0; i<4; i++) { draw -= mass[i]; if (draw <= 0) { component = i; break; } }
        const p = low[component]+uniform()*(high[component]-low[component]);
        const time = Math.exp(mu[component]+sigma[component]*normalQuantile(Math.min(1-Number.EPSILON,Math.max(Number.EPSILON,p))));
        return { mode: component === 3 ? "sitting" : component < 2 ? "immediate" : "thinking",
            seconds: Math.max(0,Math.min(deadline-elapsed,time-elapsed)) };
    }
}
