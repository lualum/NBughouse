import assert from "node:assert/strict";
import test from "node:test";
import { Settings } from "../../public/src/settings";

test("low-time animation disabling defaults on and ignores a saved opt-out", () => {
    let cookie = "";
    const previousDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: {
            get cookie() {
                return cookie;
            },
            set cookie(value: string) {
                cookie = value.split(";")[0];
            },
        },
    });

    try {
        const settings = new Settings();
        assert.equal(settings.disableAnimationsOnLowTime, true);

        cookie = `bughouse-settings=${encodeURIComponent(
            JSON.stringify({ disableAnimationsOnLowTime: false }),
        )}`;

        const migratedSettings = new Settings();
        assert.equal(migratedSettings.disableAnimationsOnLowTime, true);
        assert.equal(new Settings().disableAnimationsOnLowTime, true);
    } finally {
        if (previousDocument)
            Object.defineProperty(globalThis, "document", previousDocument);
        else
            Reflect.deleteProperty(globalThis, "document");
    }
});
