import { botFen, botImmediateMate, botLegalMoves } from "@shared/bot-position";
import type { Move } from "@shared/chess";
import { RoomStatus, type Room } from "@shared/room";
import { BotTimingTracker, type TimingSnapshot } from "@shared/bot-timing-features";
import type { TimingFeatures, TimingPredictor } from "@shared/human-timing";

interface TurnPlan {
    due: number;
    deadline: number;
    fen: string;
    legal: Map<string, Move>;
    immediate?: string;
    move?: Move;
    timing: TimingSnapshot;
}
type BotAction =
    | { kind: "timing"; board: number; features: TimingFeatures }
    | { kind: "move"; board: number; move: Move }
    | { kind: "search"; board: number; fen: string; legal: Map<string, Move>; plan: TurnPlan }
    | { kind: "wait"; until: number };

/** One timeline per board; the host owns the single wake timer and engine. */
export class BotScheduler {
    private plans = new Map<number, TurnPlan>();
    private room?: Room;
    private lastBoard = -1;
    private model?: TimingPredictor;
    constructor(private random = Math.random, private tracker = new BotTimingTracker()) {}

    setTimingModel(model: TimingPredictor): void { this.model = model; }
    observe(room: Room, now: number): void { this.tracker.observe(room,now); }

    clear(): void { this.plans.clear(); this.room = undefined; this.tracker.clear(); }
    moved(board: number): void { this.plans.delete(board); }

    next(room: Room, now: number): BotAction {
        if (this.room !== room) { this.plans.clear(); this.room = room; }
        if (room.status !== RoomStatus.PLAYING) { this.clear(); return { kind: "wait", until: Infinity }; }
        if (!this.model) throw new Error("Bot timing model is not loaded.");
        const active: number[] = [];
        for (const [board, match] of room.game.matches.entries()) {
            if (!match.getPlayer(match.chess.turn)?.isBot) { this.plans.delete(board); continue; }
            const fen = botFen(match.chess);
            let plan = this.plans.get(board);
            const remaining = Math.max(0, (match.chess.turn ? match.whiteTime : match.blackTime) -
                Math.max(0, now - (match.lastMoveTime ?? now)));
            // The game authority handles flags. Do not invent a move delay at zero time.
            if (remaining === 0) { this.plans.delete(board); continue; }
            active.push(board);
            const deadline = now + remaining;
            if (!plan) {
                const timing = this.tracker.snapshot(room, board, now);
                if (!timing) throw new Error("Bot timing turn snapshot is unavailable.");
                if (this.model.hasPrediction && !this.model.hasPrediction(timing.features))
                    return { kind: "timing", board, features: timing.features };
                const legal = botLegalMoves(match.chess, room.game.getMoveRules());
                plan = { due: this.sampleDue(room, timing, now, deadline), deadline, fen, legal, timing };
                plan.immediate = legal.size === 1 ? legal.keys().next().value :
                    botImmediateMate(match.chess, legal, room.game.getMoveRules());
                this.plans.set(board, plan);
            } else if (plan.fen !== fen) {
                // Revalidate pockets without resetting elapsed thinking time.
                plan.fen = fen;
                plan.legal = botLegalMoves(match.chess, room.game.getMoveRules());
                plan.move = undefined;
                plan.immediate = plan.legal.size === 1 ? plan.legal.keys().next().value :
                    botImmediateMate(match.chess, plan.legal, room.game.getMoveRules());
            }
            if (plan.immediate && !plan.move) {
                this.accept(room, { kind: "search", board, fen, legal: plan.legal, plan }, plan.immediate);
            }
            // A clock correction can invalidate a sample. Condition on the corrected
            // clock instead of clamping the delay to an artificial deadline spike.
            if (plan.due >= deadline) plan.due = this.sampleDue(room, plan.timing, now, deadline);
            plan.deadline = deadline;
        }
        let until = Infinity;
        for (const board of active) {
            const plan = this.plans.get(board)!;
            if (!plan.move) continue;
            if (now < plan.due) { until = Math.min(until, plan.due); continue; }
            const match = room.game.matches[board];
            if (!match.chess.isLegal(plan.move, false, room.game.getMoveRules())) {
                plan.move = undefined;
                continue;
            }
            return { kind: "move", board, move: plan.move };
        }
        const order = active.sort((a, b) =>
            ((a - this.lastBoard - 1 + room.game.matches.length) % room.game.matches.length) -
            ((b - this.lastBoard - 1 + room.game.matches.length) % room.game.matches.length));
        for (const board of order) {
            const plan = this.plans.get(board)!;
            if (plan.move) continue;
            this.lastBoard = board;
            const legal = plan.legal;
            if (!legal.size) continue;
            return { kind: "search", board, fen: plan.fen, legal, plan };
        }
        return { kind: "wait", until };
    }

    private sampleDue(room: Room, timing: TimingSnapshot, now: number, deadline: number): number {
        const sample = this.model!.sample(timing.features, room.botSpeed, this.random,
            Math.max(0, now - timing.at) / 1000, (deadline - timing.at) / 1000);
        if (!sample || !Number.isFinite(sample.seconds) || sample.seconds < 0 || now + sample.seconds * 1000 >= deadline)
            throw new Error("Bot timing model could not sample a delay within the remaining clock.");
        return now + sample.seconds * 1000;
    }

    accept(room: Room, action: Extract<BotAction, { kind: "search" }>, best: string): void {
        if (this.room !== room || this.plans.get(action.board) !== action.plan ||
            botFen(room.game.matches[action.board].chess) !== action.fen) return;
        const move = action.legal.get(best);
        if (!move) throw new Error("The bot engine returned an unsupported move.");
        action.plan.move = room.game.config.pocketShare === "none" && room.game.getCapturedPiece(action.board, move)
            ? { ...move, captureRecipient: room.game.getCaptureRecipientBoards(action.board)[0] }
            : move;
    }
}
