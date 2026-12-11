# Userscript

Tampermonkey script that runs on chess.com, detects the game-over event and sends the
game id to the server: `POST /game-finished` with the `USERSCRIPT_TOKEN` value in the
`X-Chess-Review-Token` header.

The script is saved here as `chess-review.user.js`, **with the token replaced by a
placeholder** (e.g. `const TOKEN = "PASTE_YOUR_TOKEN";`) before committing.
A copy that still holds the real token can be kept as `chess-review.local.js` –
that name is git-ignored.
