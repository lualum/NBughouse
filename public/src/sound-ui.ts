import { getAssetPath } from "./app-paths";
import { soundThemes, type SoundName } from "./settings";
import { gs } from "./session";

export function playSound(source: SoundName): void {
    if (!gs.settings.sounds) return;

    const soundTheme =
        soundThemes.find((theme) => theme.id === gs.settings.soundTheme) ||
        soundThemes[0];
    // Unmapped cues are silent; only castling falls back to the move sound.
    const file =
        soundTheme.sounds[source] ||
        (source === "castle" ? soundTheme.sounds.move : undefined);
    if (!file) return;

    const sound = new Audio(getAssetPath(`sound/${soundTheme.id}/${file}`));
    console.log(`Playing sound: ${soundTheme.id}/${file}`);
    sound.play().catch((error) => console.error("Sound play failed:", error));
}
