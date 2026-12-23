import { initGameSocket } from "./game-socket";
import { initGameControls } from "./game-ui";
import { initMenuSocket } from "./menu-socket";
import { initMenuControls } from "./menu-ui";
import { initSession } from "./session";
import { initChatControls } from "./chat-ui";
import { initSidebarControls } from "./sidebar-ui";
import { checkURLForRoom } from "./url";
import { initBotHost } from "./bot-host";
import { initFullscreenControls } from "./fullscreen-ui";

document.addEventListener("DOMContentLoaded", () => {
    (function () {
        const session = initSession();
        initMenuSocket();
        // The menu builds its background with the game board renderer.
        initGameControls();
        initMenuControls();
        initGameSocket();
        initBotHost();
        initSidebarControls();
        initChatControls();
        initFullscreenControls();

        const checkRoomURLAfterProfileLoads = () => {
            session.socket.off(
                "created-player",
                checkRoomURLAfterProfileLoads,
            );
            session.socket.off("sent-player", checkRoomURLAfterProfileLoads);
            void checkURLForRoom();
        };
        session.socket.once("created-player", checkRoomURLAfterProfileLoads);
        session.socket.once("sent-player", checkRoomURLAfterProfileLoads);
        session.socket.connect();
    })();
});
