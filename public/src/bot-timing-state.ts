import { BotTimingTracker } from "@shared/bot-timing-features";

// Move application records before queued premoves can emit nested move events.
export const botTimingTracker = new BotTimingTracker();
