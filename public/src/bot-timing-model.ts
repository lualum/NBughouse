import type { TimingFeatures, TimingPredictor } from "@shared/human-timing";
import { getAssetPath } from "./app-paths";

export interface LoadedBotTimingModel extends TimingPredictor {
    prepare(features: TimingFeatures): Promise<void>;
    dispose(): void;
}

type SparseModel = {
    config: { n_components: number; min_sigma: number; max_sigma: number; num_buckets: number; use_feature_hashing: boolean };
    a_bias: number[]; mu_bias: number[]; log_sigma_bias: number[];
    w_a: Record<string, number>[]; w_mu: Record<string, number>[]; w_ls: Record<string, number>[];
};

const MODEL_URL = getAssetPath("engine/timing-model.json");

function softmax(xs: number[]): number[] {
    const m = Math.max(...xs); const exps = xs.map(x => Math.exp(x - m));
    const s = exps.reduce((a, b) => a + b, 0) || 1; return exps.map(e => e / s);
}
function normCdf(x: number, mu: number, sigma: number): number {
    const z = (x - mu) / (sigma * Math.SQRT2); return 0.5 * (1 + erf(z));
}
function erf(x: number): number {
    // Abramowitz & Stegun approximation
    const sign = x < 0 ? -1 : 1; x = Math.abs(x);
    const a1=0.254829592,a2=-0.284496736,a3=1.421413741,a4=-1.453152027,a5=1.061405429,p=0.3275911;
    const t = 1/(1+p*x);
    const y = 1-((((a5*t+a4)*t+a3)*t+a2)*t+a1)*t*Math.exp(-x*x);
    return sign*y;
}
function hashString(s: string): number {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
}

function featItems(features: Record<string, number>, cfg: SparseModel["config"]): Array<[string, number]> {
    const items: Array<[string, number]> = [];
    for (const [k, v] of Object.entries(features)) {
        if (!v) continue;
        const key = cfg.use_feature_hashing ? `h${hashString(k) % cfg.num_buckets}` : k;
        items.push([key, v]);
    }
    if (!items.length) items.push(["bias", 1]);
    return items;
}
function linear(bias: number, weights: Record<string, number>, items: Array<[string, number]>): number {
    let s = bias;
    for (const [k, v] of items) { const w = weights[k]; if (w) s += w * v; }
    return s;
}

function predictParams(model: SparseModel, features: Record<string, number>) {
    const items = featItems(features, model.config);
    const logits = model.a_bias.map((b, k) => Math.max(-30, Math.min(30, linear(b, model.w_a[k], items))));
    const pi = softmax(logits);
    const mu = model.mu_bias.map((b, k) => Math.max(-10, Math.min(10, linear(b, model.w_mu[k], items))));
    const minLs = Math.log(model.config.min_sigma), maxLs = Math.log(model.config.max_sigma);
    const sigma = model.log_sigma_bias.map((b, k) => {
        const ls = Math.max(minLs, Math.min(maxLs, linear(b, model.w_ls[k], items)));
        return Math.exp(ls);
    });
    return { pi, mu, sigma };
}
function mixtureCdf(params: {pi:number[];mu:number[];sigma:number[]}, tSeconds: number): number {
    const y = Math.log(Math.max(tSeconds, 1e-3));
    let c = 0; for (let i=0;i<params.pi.length;i++) c += params.pi[i]*normCdf(y, params.mu[i], params.sigma[i]); return c;
}
function mixtureQuantile(params: {pi:number[];mu:number[];sigma:number[]}, q: number): number {
    q = Math.min(0.999, Math.max(0.001, q));
    let lo = 0.001, hi = 120;
    for (let i=0;i<60;i++) { const mid = 0.5*(lo+hi); if (mixtureCdf(params, mid) < q) lo = mid; else hi = mid; }
    return 0.5*(lo+hi);
}
function sampleMixture(params: {pi:number[];mu:number[];sigma:number[]}, random: () => number): number {
    let r = random(); let cum = 0; let idx = params.pi.length - 1;
    for (let i=0;i<params.pi.length;i++) { cum += params.pi[i]; if (r <= cum) { idx = i; break; } }
    // Box-Muller
    const u1 = Math.min(1-Number.EPSILON, Math.max(Number.EPSILON, random()));
    const u2 = Math.min(1-Number.EPSILON, Math.max(Number.EPSILON, random()));
    const z = Math.sqrt(-2*Math.log(u1))*Math.cos(2*Math.PI*u2);
    return Math.exp(params.mu[idx] + params.sigma[idx]*z);
}

function featuresFromTimingFeatures(tf: TimingFeatures, speed: number): Record<string, number> {
    const extra = tf.extra || [];
    const feats: Record<string, number> = { bias: 1, [`level=speed_${speed}`]: 1 };
    // Layout from bot-timing-features.ts: 2 boards*(8+64)=144, 4 seats*10=40, 3 meta, 64 history
    const seat0 = 144;
    const remainingLog = extra[seat0 + 5] ?? 0;
    const remaining = Math.expm1(remainingLog);
    const base = Math.expm1(extra[184] ?? Math.log1p(180));
    const increment = Math.expm1(extra[185] ?? 0);
    const seatIsWhite = (extra[186] ?? 1) >= 0.5;
    const ownFullmove = Math.expm1(extra[2] ?? 0);
    const ply = Math.max(1, ownFullmove * 2 - (seatIsWhite ? 1 : 0));

    feats[`color=${seatIsWhite ? "white" : "black"}`] = 1;
    feats["board=A"] = 1;
    feats["rating_bin=na"] = 1;
    feats["opp_rating_bin=na"] = 1;
    const tc = `${Math.round(base)}+${Math.round(increment)}`;
    feats[`tc=${tc}|${increment > 0 ? "inc" : "noinc"}`] = 1;
    const phase = ply <= 10 ? "opening" : ply <= 30 ? "mid" : ply <= 60 ? "late" : "very_late";
    feats[`split_phase=${phase}`] = 1;
    if (remaining >= 0) {
        feats["clock_sec"] = Math.min(remaining, 600) / 60;
        feats["clock_log"] = Math.log1p(Math.max(remaining, 0));
        const bucket = remaining < 5 ? "lt5" : remaining < 15 ? "lt15" : remaining < 30 ? "lt30" : remaining < 60 ? "lt60" : remaining < 120 ? "lt120" : remaining < 300 ? "lt300" : "ge300";
        feats[`clock_bucket=${bucket}`] = 1;
    }
    feats["base_sec"] = Math.min(base, 900) / 60;
    feats["increment_sec"] = Math.min(increment, 30);
    feats["has_increment"] = increment > 0 ? 1 : 0;
    feats["ply"] = Math.min(ply, 200) / 20;
    feats["ply_log"] = Math.log1p(Math.max(ply, 0));
    feats["move_no"] = Math.min(ownFullmove, 120) / 20;
    if (base > 0) feats["clock_frac"] = Math.max(0, Math.min(remaining / Math.max(base, 1), 2));

    // Recent self timing history from encoded move history (last 8 entries * 8 fields)
    const histBase = 187;
    const self: number[] = [];
    for (let i = 0; i < 8; i++) {
        const off = histBase + i * 8;
        const known = extra[off + 0] > 0.5;
        const seatIndex = Math.round((extra[off + 1] ?? 0) * 3); // 0 is own white in our mapping
        const spentLog = extra[off + 6] ?? 0;
        const spentKnown = extra[off + 7] > 0.5;
        if (known && spentKnown && seatIndex === 0) self.push(Math.expm1(spentLog));
    }
    const last = self.slice(-4);
    for (let i=0;i<last.length;i++) feats[`self_prev_log_rt_${i+1}`] = Math.log(Math.max(last[i], 1e-3));
    if (last.length) {
        feats["self_prev_rt_mean"] = last.reduce((a,b)=>a+b,0)/last.length;
        feats["self_prev_log_rt_mean"] = last.reduce((a,b)=>a+Math.log(Math.max(b,1e-3)),0)/last.length;
    }
    return feats;
}

class BughousePlayerTimingModel implements LoadedBotTimingModel {
    constructor(private model: SparseModel) {}
    hasPrediction(_features: TimingFeatures): boolean { return true; }
    async prepare(_features: TimingFeatures): Promise<void> {}
    dispose(): void {}
    sample(features: TimingFeatures, speed: number, random: () => number, elapsed: number, deadline: number): { mode: "immediate" | "thinking" | "sitting"; seconds: number } | undefined {
        if (!(elapsed >= 0) || !(deadline > elapsed)) return;
        const mapped = featuresFromTimingFeatures(features, speed);
        const params = predictParams(this.model, mapped);
        // sample conditionally within [elapsed, deadline)
        const low = mixtureCdf(params, Math.max(0.001, elapsed));
        const high = mixtureCdf(params, Math.max(elapsed + 0.001, deadline));
        const mass = Math.max(0, high - low);
        if (!(mass > 1e-9)) {
            // fallback: unconstrained sample clipped
            const t = Math.min(deadline - 0.001, Math.max(elapsed, sampleMixture(params, random)));
            const sec = Math.max(0, t - elapsed);
            return { mode: sec < 0.25 ? "immediate" : "thinking", seconds: sec };
        }
        const u = low + Math.min(1 - Number.EPSILON, Math.max(Number.EPSILON, random())) * mass;
        const t = mixtureQuantile(params, Math.min(0.999, Math.max(0.001, u)));
        const seconds = Math.max(0, Math.min(deadline - elapsed - 0.001, t - elapsed));
        return { mode: seconds < 0.25 ? "immediate" : "thinking", seconds };
    }
}

export async function loadBotTimingModel(signal?: AbortSignal): Promise<LoadedBotTimingModel> {
    const response = await fetch(MODEL_URL, { signal });
    if (!response.ok) throw new Error("Timing model could not load.");
    const model = await response.json() as SparseModel;
    if (!model?.config?.n_components || !Array.isArray(model.mu_bias)) throw new Error("Invalid timing model.");
    return new BughousePlayerTimingModel(model);
}
