// ==UserScript==
// @name         Chess.com game-end trigger
// @namespace    chess-review
// @version      0.5.0
// @description  Detects when a chess.com game ends and notifies the Chess Turtles server
// @match        https://www.chess.com/*
// @grant        GM_xmlhttpRequest
// @connect      localhost
// @connect      chessturtles.aardwolf-ilish.ts.net
// ==/UserScript==

// Paste the value of USERSCRIPT_TOKEN from .env here in Tampermonkey.
// Never commit the real token - keep a private copy as chess-review.local.js (git-ignored).
const TOKEN = "PASTE_YOUR_TOKEN";

(function () {
  "use strict";

  const VERSION = "0.5.0";
  // tried in order: the PC running the server first, then the public address (any other computer)
  const SERVER_URLS = [
    "http://localhost:8000/game-finished",
    "https://chessturtles.aardwolf-ilish.ts.net/game-finished",
  ];
  const MODAL_SELECTOR = ".game-over-modal-shell-container";
  const REVIEW_LINK_SELECTOR = 'a[href*="/analysis/game/"]';
  const handledGames = new Set();

  function extractGameInfo(modal) {
    const link = modal.querySelector(REVIEW_LINK_SELECTOR);
    if (!link) return null;

    // "/analysis/game/live/186921569016?tab=review" -> type "live", id "186921569016"
    const match = link.getAttribute("href").match(/\/analysis\/game\/(\w+)\/(\d+)/);
    if (!match) return null;

    const [, gameType, gameId] = match;
    return {
      gameType,
      gameId,
      gameUrl: `https://www.chess.com/game/${gameType}/${gameId}`,
      detectedAt: new Date().toISOString(),
    };
  }

  function sendToServer(info, index = 0) {
    const url = SERVER_URLS[index];
    if (!url) {
      console.error("[chess-review] no server reachable. Is the server running?");
      return;
    }
    const tryNext = (reason) => {
      console.warn(`[chess-review] ${url} ${reason} - trying the next address`);
      sendToServer(info, index + 1);
    };
    GM_xmlhttpRequest({
      method: "POST",
      url,
      headers: {
        "Content-Type": "application/json",
        "X-Chess-Review-Token": TOKEN,
      },
      data: JSON.stringify(info),
      timeout: 5000,
      onload: (res) => {
        console.log(`[chess-review] ${url} replied ${res.status}:`, res.responseText);
      },
      onerror: () => tryNext("not reachable"),
      ontimeout: () => tryNext("timed out"),
    });
  }

  function checkForGameOver() {
    const modal = document.querySelector(MODAL_SELECTOR);
    if (!modal) return;

    const info = extractGameInfo(modal);
    if (!info || handledGames.has(info.gameId)) return;

    handledGames.add(info.gameId);
    console.log("[chess-review] GAME OVER", info);
    sendToServer(info);
  }

  const observer = new MutationObserver(checkForGameOver);
  observer.observe(document.body, { childList: true, subtree: true });

  console.log(`[chess-review] v${VERSION} loaded on`, location.href);
})();
