import assert from "node:assert/strict";
import test from "node:test";
import { isFullscreenShortcut } from "../../public/src/fullscreen-ui";

test("Tab toggles fullscreen unless repeated, shifted, or modified", () => {
    const base = {
        key: "Tab",
        repeat: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
    };

    assert.equal(isFullscreenShortcut(base), true);
    assert.equal(isFullscreenShortcut({ ...base, repeat: true }), false);
    assert.equal(isFullscreenShortcut({ ...base, shiftKey: true }), false);
    assert.equal(isFullscreenShortcut({ ...base, ctrlKey: true }), false);
    assert.equal(isFullscreenShortcut({ ...base, metaKey: true }), false);
    assert.equal(isFullscreenShortcut({ ...base, altKey: true }), false);
    assert.equal(isFullscreenShortcut({ ...base, key: "Enter" }), false);
});
