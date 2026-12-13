# MediaPipe Tasks Vision 1.4.0 (Apache 2.0, Google)

Used only by `modules/form-check` (camera form check). Everything runs on the phone: nothing is fetched from the internet.

- `vision_bundle.mjs`: npm `@mediapipe/tasks-vision@1.4.0` (source map line removed).
- `wasm/vision_wasm_internal.{js,wasm}`: the same package's wasm folder (SIMD build; the module variant is not used).
- `pose_landmarker_full.task`: Pose Landmarker "full" model, float16, from
  storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/ (Apache 2.0).
- `LICENSE`, `NOTICE`: from the npm package.
