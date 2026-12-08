import { Color, PieceType, type Move, type BoardPosition } from "./chess";
import type { Room } from "./room";
import type { TimingFeatures } from "./human-timing";

export interface TimingHistoryMove { board: number; color: Color; move: Move; seconds?: number }
export interface TimingSnapshot { features: TimingFeatures; at: number }
const pieces = [PieceType.PAWN,PieceType.KNIGHT,PieceType.BISHOP,PieceType.ROOK,PieceType.QUEEN,PieceType.KING];
const pieceNumber = (type: PieceType) => type === PieceType.PROMOTED_QUEEN ? 5 : pieces.indexOf(type)+1;
const square = (position: BoardPosition) => (7-position.row)*8+position.col;

/** Matches bughouse-player's bughouse_timing/features.py. Ratings are unknown. */
export function encodeBotTiming(room: Room, own: number, partner: number, now: number,
    history: TimingHistoryMove[]): TimingFeatures {
    const boards = [own,partner];
    const seat = room.game.matches[own].chess.turn === Color.WHITE ? 0 : 1;
    const order = [seat,1-seat,3-seat,2+seat];
    const squares: number[] = [], extra: number[] = [];
    for (const bi of boards) {
        const c = room.game.matches[bi].chess;
        for (let rank=0; rank<8; rank++) for (let col=0; col<8; col++) {
            const p = c.board[7-rank][col];
            squares.push(p ? pieceNumber(p.type)+(p.color === Color.BLACK ? 6 : 0) : 0);
        }
        extra.push(c.turn,Number(c.isCheck()),Math.log1p(c.fullmoveNumber),Number(c.whiteCastleShort),
            Number(c.whiteCastleLong),Number(c.blackCastleShort),Number(c.blackCastleLong),
            c.enPassantTarget ? (square(c.enPassantTarget)+1)/64 : 0);
        for (let rank=0; rank<8; rank++) for (let col=0; col<8; col++)
            extra.push(Number(c.board[7-rank][col]?.type === PieceType.PROMOTED_QUEEN));
    }
    const base = room.game.config.timeBase, increment = room.game.config.timeType === "increment" ? room.game.config.timeBonus : 0;
    for (const s of order) {
        const m = room.game.matches[boards[Math.floor(s/2)]];
        const color = s%2 === 0 ? Color.WHITE : Color.BLACK;
        for (const piece of pieces.slice(0,5)) extra.push(Math.log1p(m.chess.getPocket(color).get(piece) ?? 0));
        const remaining = Math.max(0,((color === Color.WHITE ? m.whiteTime : m.blackTime)-
            (m.chess.turn === color ? Math.max(0,now-(m.lastMoveTime ?? now)) : 0))/1000);
        extra.push(Math.log1p(remaining),1,remaining/Math.max(base,increment),0,0);
    }
    extra.push(Math.log1p(base),Math.log1p(increment),Number(seat === 0));
    const recent = history.filter(event => boards.includes(event.board)).slice(-8);
    for (let i=recent.length; i<8; i++) extra.push(...Array<number>(8).fill(0));
    for (const event of recent) {
        const s = boards.indexOf(event.board)*2+(event.color === Color.WHITE ? 0 : 1);
        const m = event.move;
        extra.push(1,order.indexOf(s)/3,m.from.loc === "board" ? (square(m.from)+1)/64 : 0,
            m.to.loc === "board" ? (square(m.to)+1)/64 : 0,
            m.from.loc === "pocket" ? pieceNumber(m.from.type)/6 : 0,
            m.promotion ? pieceNumber(m.promotion)/6 : 0,
            event.seconds === undefined ? 0 : Math.log1p(Math.max(0,event.seconds)),Number(event.seconds !== undefined));
    }
    // Match the training encoder's float32 feature serialization.
    return { squares, extra: Array.from(new Float32Array(extra)) };
}

/** Freeze every turn before engine search or subsequent teammate moves. */
export class BotTimingTracker {
    private room?: Room;
    private game?: Room["game"];
    private snapshots = new Map<number,TimingSnapshot>();
    private history: TimingHistoryMove[] = [];
    private clocks: (number | undefined)[][] = [];

    clear(): void { this.room = undefined; this.game = undefined; this.snapshots.clear(); this.history = []; this.clocks = []; }

    observe(room: Room, now: number): void {
        if (this.room !== room || this.game !== room.game) {
            this.clear(); this.room = room; this.game = room.game;
            this.clocks = room.game.matches.map(m => [
                m.chess.turn === Color.BLACK || room.revision === 0 ? m.whiteTime : undefined,
                m.chess.turn === Color.WHITE || room.revision === 0 ? m.blackTime : undefined,
            ]);
        }
        for (let board=0; board<room.game.matches.length; board++) {
            if (this.snapshots.has(board)) continue;
            const partner = room.game.getCaptureRecipientBoards(board)[0];
            if (partner === undefined) continue;
            this.snapshots.set(board,{ at:now,features:encodeBotTiming(room,board,partner,now,this.history) });
        }
    }

    moved(room: Room, board: number, move: Move, now: number): void {
        if (this.room !== room || this.game !== room.game) this.observe(room,now);
        const match = room.game.matches[board];
        const color = match.chess.turn === Color.WHITE ? Color.BLACK : Color.WHITE;
        const index = color === Color.WHITE ? 0 : 1;
        const clock = color === Color.WHITE ? match.whiteTime : match.blackTime;
        const previous = this.clocks[board]?.[index];
        const bonus = room.game.config.timeType === "increment" ? room.game.config.timeBonus*1000 : 0;
        const spent = previous === undefined ? undefined : (previous+bonus-clock)/1000;
        this.history.push({ board,color,move,seconds:spent !== undefined && spent >= 0 ? spent : undefined });
        if (this.history.length > 64) this.history.shift();
        this.clocks[board][index] = clock;
        this.snapshots.delete(board);
        this.observe(room,now);
    }

    snapshot(room: Room, board: number, now: number): TimingSnapshot | undefined {
        this.observe(room,now);
        return this.snapshots.get(board);
    }
}
