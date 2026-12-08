import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import test from "node:test";
import { HumanTimingModel, type TimingFeatures } from "../../shared/src/human-timing";
import { BotTimingTracker, encodeBotTiming, type TimingHistoryMove } from "../../shared/src/bot-timing-features";
import { Chess, Color, PieceType, type Move } from "../../shared/src/chess";
import { botFen, moveUci } from "../../shared/src/bot-position";
import { configureBotRoom } from "../../shared/src/bots";
import { Room } from "../../shared/src/room";
import { Player } from "../../shared/src/player";
import { BotScheduler } from "../../public/src/bot-scheduler";
import { LegacyHumanTimingModel } from "../../shared/src/legacy-human-timing";

/** Synthetic learned distributions for deterministic scheduler tests, never app assets. */
function metadata(): ArrayBuffer {
    const values = [10,25,50,70,85,93,97,99,99.9, 2,1.8,1.6,1.3,1,.9,.8,.7,.5,
        ...Array(30).fill(1), ...Array.from({length:30}, (_, i) => [i,i+.5,i+.999]).flat()];
    const buffer = new ArrayBuffer(52+values.length*4), data = new DataView(buffer);
    [0x32544842,2,30,3,values.length].forEach((v,i) => data.setUint32(i*4,v,true));
    values.forEach((v,i) => data.setFloat32(52+i*4,v,true));
    return buffer;
}
const logits = () => Array.from({length:30}, (_, i) => -((i-2)**2));
function model() { return new HumanTimingModel(metadata(), async () => logits()); }
function room(boards: 2 | 3 = 2) {
    const r = new Room("TEST","host");
    configureBotRoom(r,{boards,level:5,speed:5},new Player("host"));
    assert.ok(r.tryStartRoom(1000));
    return r;
}
function move(uci: string): Move {
    const position = (square: string) => ({ loc:"board" as const,row:8-Number(square[1]),col:"abcdefgh".indexOf(square[0]) });
    return { from: uci[1] === "@" ? {loc:"pocket",color:Color.BLACK,type:uci[0] as PieceType} : position(uci.slice(0,2)),
        to:position(uci.slice(2,4)) };
}

test("installed timing assets remain usable during the versioned rollout", () => {
    const bytes=readFileSync(resolve("public/assets/engine/human-timing.bin"));
    const buffer=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
    const version=new DataView(buffer).getUint32(0,true);
    if (version===0x31544842) {
        const m=new LegacyHumanTimingModel(buffer), r=room();
        assert.ok(m.sample(encodeBotTiming(r,0,1,1000,[]),5,()=>.5,0,180));
    } else {
        const m=new HumanTimingModel(buffer);
        const graph=readFileSync(resolve("public/assets/engine/clock-transformer.onnx"));
        assert.equal(createHash("sha256").update(graph).digest("hex"),m.modelSHA256);
    }
});

test("transformer metadata, empirical bucket timing, and calibrated speeds", async () => {
    const m = model(), r = room(), f = encodeBotTiming(r,0,1,1000,[]);
    await m.prepare(f);
    let last = Infinity;
    for (let speed=1; speed<=9; speed++) {
        const d = m.distribution(f,speed);
        assert.ok(Math.abs(d.probability.reduce((a,b)=>a+b,0)-1) < 1e-12);
        assert.ok(d.quantiles[2][1] <= last); last = d.quantiles[2][1];
        const sampled = m.sample(f,speed,()=>.5,.5,2);
        assert.ok(sampled && sampled.seconds >= 0 && sampled.seconds < 1.5);
    }
    assert.equal(m.sample(f,5,()=>.5,2,2),undefined);
    const invalid = metadata(); new DataView(invalid).setUint32(4,999,true);
    assert.throws(()=>new HumanTimingModel(invalid),/Unsupported/);
    const legacy = metadata(); new DataView(legacy).setUint32(0,0x31544842,true);
    assert.throws(()=>new HumanTimingModel(legacy),/Unsupported/);
});

test("asynchronous inference is deduplicated and disposed results cannot be applied", async () => {
    let calls=0;
    const m = new HumanTimingModel(metadata(), async () => { calls++; return logits(); });
    const f = encodeBotTiming(room(),0,1,1000,[]);
    assert.throws(()=>m.sample(f,5,()=>.5,0,180),/not ready/);
    await Promise.all([m.prepare(f),m.prepare(f)]);
    assert.equal(calls,1);
    assert.ok(m.hasPrediction(f));
    m.dispose();
    await assert.rejects(m.prepare(f),/stopped/);
    assert.throws(()=>m.distribution(f,5),/not ready/);
    let finish!: (value: number[]) => void, released=0;
    const late = new HumanTimingModel(metadata(), () => new Promise(resolve => {finish=resolve;}), () => {released++;});
    const pending = late.prepare(f);
    late.dispose(); finish(logits());
    await assert.rejects(pending,/stopped/);
    assert.equal(released,1);
});

test("fullmove numbers and turn snapshots survive serialization and pocket changes", () => {
    const c = new Chess();
    c.doMove(move("e2e4")); assert.equal(c.fullmoveNumber,1);
    c.doMove(move("e7e5")); assert.equal(c.fullmoveNumber,2);
    assert.equal(c.clone().fullmoveNumber,2);
    assert.equal(Chess.deserialize(c.serialize()).fullmoveNumber,2);
    const legacy = c.serialize(); delete legacy.fullmoveNumber;
    assert.equal(Chess.deserialize(legacy).fullmoveNumber,1);
    const r = room(), tracker = new BotTimingTracker();
    tracker.observe(r,1000);
    const first = structuredClone(tracker.snapshot(r,0,1000));
    r.game.matches[0].chess.whitePocket.set(PieceType.KNIGHT,1); r.revision++;
    assert.deepEqual(tracker.snapshot(r,0,1300),first);
    const played = move("e2e4"); r.game.doMove(0,played,1400); r.revision++;
    tracker.moved(r,0,played,1400);
    assert.equal(tracker.snapshot(r,0,1400)!.at,1400);
    assert.notDeepEqual(tracker.snapshot(r,0,1400)!.features,first?.features);
});

test("scheduler includes asynchronous inference latency in model timing", async () => {
    const r = room(), tracker = new BotTimingTracker(), scheduler = new BotScheduler(()=>.5,tracker), m = model();
    scheduler.observe(r,1000); scheduler.setTimingModel(m);
    const timing = scheduler.next(r,1100);
    assert.equal(timing.kind,"timing"); if (timing.kind !== "timing") return;
    await m.prepare(timing.features);
    const expected = m.sample(timing.features,5,()=>.5,.25,180)!;
    const action = scheduler.next(r,1250);
    assert.equal(action.kind,"search"); if (action.kind !== "search") return;
    assert.equal(action.board,1);
    assert.ok(Math.abs(action.plan.due-(1250+expected.seconds*1000)) < 1e-5);
    const due = action.plan.due;
    r.game.matches[1].chess.whitePocket.set(PieceType.KNIGHT,1); r.revision++;
    const refresh = scheduler.next(r,1300);
    assert.equal(refresh.kind,"search"); if (refresh.kind !== "search") return;
    assert.equal(refresh.plan.due,due);
    scheduler.accept(r,refresh,"e2e4");
    assert.equal(scheduler.next(r,due).kind,"move");
});

test("three-board bots project the actual capture-recipient pair", async () => {
    const r = room(3), tracker = new BotTimingTracker(), m = model();
    for (let board=0; board<3; board++) {
        const f = tracker.snapshot(r,board,1000)!.features;
        await m.prepare(f);
        assert.equal(m.distribution(f,5).probability.length,30);
    }
});

test("forced replies skip search while retaining the model's exact timing at all speeds", async () => {
    for (let speed=1; speed<=9; speed++) {
        const r = room(); r.botSpeed = speed;
        const chess = new Chess(); chess.board = chess.board.map(row=>row.map(()=>undefined));
        chess.whiteCastleShort = chess.whiteCastleLong = chess.blackCastleShort = chess.blackCastleLong = false;
        chess.board[7][7] = {type:PieceType.KING,color:Color.WHITE};
        chess.board[5][5] = {type:PieceType.KING,color:Color.BLACK};
        chess.board[7][0] = {type:PieceType.ROOK,color:Color.BLACK};
        r.game.matches[1].chess = chess;
        const scheduler = new BotScheduler(()=>.5), m = model(); scheduler.setTimingModel(m);
        const timing = scheduler.next(r,1000);
        assert.equal(timing.kind,"timing"); if (timing.kind !== "timing") return;
        await m.prepare(timing.features);
        const expected = m.sample(timing.features,speed,()=>.5,0,180)!;
        const wait = scheduler.next(r,1000);
        assert.deepEqual(wait,{kind:"wait",until:1000+expected.seconds*1000});
        const action = scheduler.next(r,1000+expected.seconds*1000);
        assert.equal(action.kind,"move"); if (action.kind !== "move") return;
        assert.equal(moveUci(action.move),"h1h2");
    }
});

test("long model predictions have no pacing cap or additional tactical waiting phase", () => {
    const r = room(), scheduler = new BotScheduler(()=>.5);
    let calls=0;
    scheduler.setTimingModel({sample:()=>{ calls++; return {mode:"thinking",seconds:150}; }});
    const search = scheduler.next(r,1000);
    assert.equal(search.kind,"search"); if (search.kind !== "search") return;
    assert.equal(search.plan.due,151000);
    scheduler.accept(r,search,"e2e4"); r.revision++;
    assert.deepEqual(scheduler.next(r,150000),{kind:"wait",until:151000});
    assert.equal(scheduler.next(r,151000).kind,"move");
    assert.equal(calls,1);
});

const python = process.env.BUGHOUSE_TIMING_PYTHON;
const playerDirectory = resolve(process.env.BUGHOUSE_PLAYER_DIR ?? "../bughouse-player");
const artifact = resolve(process.env.BUGHOUSE_TIMING_MODEL_DIR ?? resolve(playerDirectory, "artifacts/reference"));
const readyArtifact = existsSync(resolve(artifact,"clock-transformer.onnx"));
test("actual ONNX WASM and Python distributions agree after captures, drops, and promotions",
    {skip: !python || !readyArtifact ? "A transformer checkpoint and BUGHOUSE_TIMING_PYTHON are required" : false}, async () => {
    const ort = await import("onnxruntime-web"); ort.env.wasm.numThreads=1;
    const session = await ort.InferenceSession.create(new Uint8Array(readFileSync(resolve(artifact,"clock-transformer.onnx"))),
        {executionProviders:["wasm"]});
    try {
        const buffer = readFileSync(resolve(artifact,"human-timing.bin"));
        const m = new HumanTimingModel(buffer.buffer.slice(buffer.byteOffset,buffer.byteOffset+buffer.byteLength), async f => {
            const result = await session.run({squares:new ort.Tensor("int64",BigInt64Array.from(f.squares,BigInt),[1,128]),
                extra:new ort.Tensor("float32",Float32Array.from(f.extra),[1,251])});
            return Array.from(result.logits.data as Float32Array);
        });
        assert.equal(createHash("sha256").update(readFileSync(resolve(artifact,"clock-transformer.onnx"))).digest("hex"),m.modelSHA256);
        const r = room(), history: TimingHistoryMove[]=[], states: {features:TimingFeatures;[key:string]:unknown}[]=[];
        const capture = (own: number, now: number) => {
            const local=[own,1-own], seat=r.game.matches[own].chess.turn===Color.WHITE?0:1;
            const clocks=local.flatMap(b=>[Color.WHITE,Color.BLACK].map(color=>{
                const board=r.game.matches[b];
                return Math.max(0,((color===Color.WHITE?board.whiteTime:board.blackTime)-
                    (board.chess.turn===color?Math.max(0,now-(board.lastMoveTime??now)):0))/1000);
            }));
            states.push({boards:local.map(b=>botFen(r.game.matches[b].chess)),seat,clocks,
                history:history.map(e=>({seat:local.indexOf(e.board)*2+(e.color===Color.WHITE?0:1),uci:moveUci(e.move),seconds:e.seconds})),
                features:encodeBotTiming(r,own,1-own,now,history)});
        };
        capture(0,1000); let now=1000;
        for (const [board,uci] of [[0,"e2e4"],[1,"d2d4"],[0,"d7d5"],[0,"e4d5"],[1,"P@e6"],[0,"g8f6"]] as const) {
            const color=r.game.matches[board].chess.turn, played=move(uci);
            now+=500; r.game.doMove(board,played,now); r.revision++;
            history.push({board,color,move:played,seconds:.5}); capture(board,now);
        }
        r.game.matches[0].chess.board[3][3]={type:PieceType.PROMOTED_QUEEN,color:Color.WHITE}; capture(0,now);
        const script=[
            'import json,sys', 'sys.path.insert(0,sys.argv[1])', 'import chess',
            'from chess.variant import CrazyhouseBoard', 'from bughouse_timing.features import encode',
            'from bughouse_timing.inference import Predictor', 'p=Predictor(sys.argv[2]); result=[]',
            'for s in json.load(sys.stdin):',
            ' h=[(e["seat"],chess.Move.from_uci(e["uci"]),e["seconds"]) for e in s["history"]]',
            ' f=encode([CrazyhouseBoard(fen) for fen in s["boards"]],s["seat"],s["clocks"],[True]*4,[None]*4,180,0,h)',
            ' result.append({"squares":f[0].tolist(),"extra":f[1].tolist(),"distributions":[[v.tolist() for v in p.distribution(*f,speed=i)] for i in range(1,10)]})',
            'assert "torch" not in sys.modules', 'print(json.dumps(result))',
        ].join('\n');
        const child=spawnSync(python!,['-c',script,playerDirectory,artifact],{
            input:JSON.stringify(states),encoding:'utf8',maxBuffer:16*1024*1024,
        });
        assert.ifError(child.error);
        assert.equal(child.status,0,child.stderr); const expected=JSON.parse(child.stdout);
        for (let i=0;i<states.length;i++) {
            const f=states[i].features;
            assert.deepEqual(f.squares,expected[i].squares);
            f.extra.forEach((v,j)=>assert.ok(Math.abs(v-expected[i].extra[j])<1e-6));
            await m.prepare(f);
            for (let speed=1;speed<=9;speed++) {
                const d=m.distribution(f,speed), e=expected[i].distributions[speed-1];
                d.probability.forEach((v,j)=>assert.ok(Math.abs(v-e[0][j])<2e-4));
                d.quantiles.forEach((row,j)=>row.forEach((v,k)=>assert.ok(Math.abs(v-e[1][j][k])<1e-4*Math.max(1,v))));
            }
        }
    } finally { await session.release(); }
});
