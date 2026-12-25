export function initFullscreenControls(): void {
    document.addEventListener(
        "keydown",
        (event: KeyboardEvent) => {
            if (!isFullscreenShortcut(event)) return;

            event.preventDefault();
            event.stopPropagation();
            void toggleFullscreen();
        },
        true,
    );
}

export function isFullscreenShortcut(
    event: Pick<
        KeyboardEvent,
        "key" | "repeat" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey"
    >,
): boolean {
    return (
        event.key === "Tab" &&
        !event.repeat &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
    );
}

export async function toggleFullscreen(): Promise<void> {
    try {
        if (document.fullscreenElement) {
            await document.exitFullscreen();
        } else if (document.documentElement.requestFullscreen) {
            await document.documentElement.requestFullscreen();
        }
    } catch (error) {
        console.warn("Unable to toggle fullscreen:", error);
    }
}
