# X-ray

Live webcam X-ray. Pinch the air, drag out a window, and whatever is behind it (face or hands) shows its bones. Inspired by [this reel](https://www.instagram.com/reel/DhKenOKpuJI/).

```sh
npm install
npm run dev
```

Or double-click `start.command` on a Mac. Opening `index.html` directly does not work; the app needs its local server.

Works best in Chrome. All tracking runs in the browser; video never leaves the computer.

| Do this | To |
|---|---|
| Hold a pinch in empty space, then drag | Draw a window |
| Pinch inside a window, then drag | Move it |
| Mouse drag | Same as a pinch |
| Double-click a window | Remove it |
| `R` `C` `V` `F` `?` | Record, clear, switch camera, full screen, help |

Recordings have no sound.

## How it works

- `src/tracking.js` runs MediaPipe face and hand landmarks on every video frame.
- `src/pose.js` turns landmarks into one transform for the skull, one for the jaw, and one per hand bone.
- `src/render.js` adds up bone thickness, then colours it over the video inside the windows.
- `src/windows.js` handles drawing and moving windows. `src/hud.js` draws the markers and readout.
- `tools/bake-bones.mjs` rebuilds `public/models/bones.*` from the BodyParts3D STL files listed in `tools/parts.json`.

For testing without a camera, run the dev server and open `/?video=<url of a video>`. The video host must allow cross-origin use.

## Credits

- Bones: BodyParts3D, © The Database Center for Life Science, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) (files obtained via [Kevin-Mattheus-Moerman/BodyParts3D](https://github.com/Kevin-Mattheus-Moerman/BodyParts3D)). Changes: selected, simplified, smoothed and re-posed. **Keep this credit if you publish the project.**
- Bone names and IDs: [Écorché](https://github.com/Charleeh/ecorche).
- Tracking: [MediaPipe](https://github.com/google-ai-edge/mediapipe), Apache 2.0.

A visual effect, not a medical device.
