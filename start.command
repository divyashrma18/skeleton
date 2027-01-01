#!/bin/zsh -l
# Double-click to run the app. Close this window to stop it.
cd "${0:A:h}" || exit 1
[ -d node_modules ] || npm install
npm run dev
