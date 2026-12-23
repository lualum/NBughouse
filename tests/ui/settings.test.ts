import assert from "node:assert/strict";
import test from "node:test";
import { Settings } from "../../public/src/settings";

test("low-time animation preference defaults off and persists", () => {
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
        assert.equal(settings.disableAnimationsOnLowTime, false);

        settings.disableAnimationsOnLowTime = true;
        settings.save();

        assert.equal(new Settings().disableAnimationsOnLowTime, true);
    } finally {
        if (previousDocument)
            Object.defineProperty(globalThis, "document", previousDocument);
        else
            Reflect.deleteProperty(globalThis, "document");
    }
});
