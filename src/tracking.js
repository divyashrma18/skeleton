import { FaceLandmarker, HandLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';

const base = import.meta.env.BASE_URL;

export async function createTracker() {
  const files = await FilesetResolver.forVisionTasks(`${base}wasm`);
  const options = (name) => ({
    baseOptions: { modelAssetPath: `${base}models/${name}.task`, delegate: 'GPU' },
    runningMode: 'VIDEO',
  });
  const [face, hands] = await Promise.all([
    FaceLandmarker.createFromOptions(files, { ...options('face_landmarker'), numFaces: 1, outputFaceBlendshapes: true }),
    HandLandmarker.createFromOptions(files, { ...options('hand_landmarker'), numHands: 2 }),
  ]);
  return (video, time) => {
    const f = face.detectForVideo(video, time);
    const h = hands.detectForVideo(video, time);
    const jaw = f.faceBlendshapes?.[0]?.categories.find((c) => c.categoryName === 'jawOpen')?.score ?? 0;
    return {
      face: f.faceLandmarks[0] ? { points: f.faceLandmarks[0], jaw } : null,
      hands: h.landmarks.map((points, i) => ({ points, label: h.handedness[i][0].categoryName })),
    };
  };
}

// One Euro filter over a flat array: steady when still, no lag when moving.
export class Smoother {
  constructor(minCutoff, beta) { Object.assign(this, { minCutoff, beta, x: null }); }
  reset() { this.x = null; }
  // `unit` normalises speed so tuning does not depend on distance to the camera.
  push(values, time, unit) {
    if (!this.x || time - this.time > 400) {
      this.x = Float32Array.from(values);
      this.dx = new Float32Array(values.length);
      this.time = time;
      return this.x;
    }
    const dt = Math.max(1, time - this.time) / 1000;
    this.time = time;
    const alpha = (cutoff) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
    const ad = alpha(1.5);
    for (let i = 0; i < values.length; i++) {
      const v = (values[i] - this.x[i]) / dt / unit;
      this.dx[i] += ad * (v - this.dx[i]);
      this.x[i] += alpha(this.minCutoff + this.beta * Math.abs(this.dx[i])) * (values[i] - this.x[i]);
    }
    return this.x;
  }
}
