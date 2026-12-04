# Rally

A browser rally game: one timed stage through photo-real Gaussian-splat scenery, seen from a dashcam, with a car
that moves like a car.

Play: https://monsharen.github.io/Rally/

**The stage** — 511 m through the scanned alleys of the old town of Muggia, Italy: a long street, a sharp downhill
corner, and a loop round the houses. Three-two-one, drive to the finish, beat your best time (kept in the browser).
`?stage=hvar` (a scanned harbour front) and `?stage=forest` (a generated gravel stage) are also in the build.

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # headless physics tests
npm run build      # typecheck + production bundle in dist/
```

**Controls** — `W/S` or `↑/↓` throttle / brake (hold brake at a stop to reverse) · `A/D` or `←/→` steer ·
`Space` handbrake · `R` restart the stage · `T` put the car back on the road (the clock keeps running) · `M` sound ·
gamepads work (stick, triggers, A = handbrake).

**Phone** — hold it sideways: press the right half of the screen to accelerate, the left half to brake (hold at a
stop to reverse), and turn the phone like a steering wheel. `RESTART`, `RECOVER` and `SOUND` are top right.

**Deploy** — `.github/workflows/pages.yml` builds and publishes to GitHub Pages on every push
(Settings → Pages → Source must be set to "GitHub Actions").

**URL options** — `?auto` autopilot · `?lod=4` / `?lod=5` splat detail for Muggia (2.1 M / 1.0 M splats; phones
default to 5) · forest stage only: `?seed=12`, `?start=800`, `?splat=0`, `?splat=3072` ·
`?chase` start in chase view · `?scale=1` fixed render scale (turns dynamic resolution off).

## How it's put together

| Area | Where | Notes |
| --- | --- | --- |
| Race | `src/game/race.ts`, `src/main.ts` | Countdown, stage clock, finish, best time per stage in local storage, restart and recover. |
| Sound | `src/game/audio.ts` | Synthesised with Web Audio (no files): engine pitch follows rpm, tyre squeal follows slip, road rumble follows speed, plus impacts and beeps. |
| Stages | `src/stages/` | `splatStreet.ts`: a captured splat scene with ground, route and guard rails derived from the scan. `forest.ts`: the generated gravel stage. Both implement `Stage`. |
| Scan to stage | `tools/build_splat_stage.py`, `src/world/heightGrid.ts` | Finds the scanned floor, path-finds a route between a few waypoints along the widest, gentlest streets, lays a smooth driving surface along it and fits a guard rail down each side. |
| Forest stage | `src/world/track.ts`, `terrain.ts` | Seeded closed spline, carved into a 1 km² heightmap (flat bed, banks, natural ground beyond). |
| Physics | `src/vehicle/car.ts` | Rapier rigid body at 120 Hz with our own model on top: ray suspension with bump stops and anti-roll bars, combined-slip tyres tuned for loose surfaces, per-wheel spin, 4WD drivetrain with torque curve and sequential auto box, surface-dependent grip. |
| Photo forest | `src/world/photoWalls.ts`, `tools/build_photo_assets.py` | Real forest panoramas unrolled into true-scale strips and cut into tree-sized slices. Each slice stands on its own card at its own depth, turned to face oncoming traffic, with a continuous back wall behind; sky keyed out in the shader. |
| Gaussian splats | `src/world/splatStage.ts` | [Spark](https://sparkjs.dev) splat renderer. Loads a captured scene from `public/splats/stage.json` if present; otherwise builds a ~70 m "panorama bubble" from one real 360° photo projected onto our terrain and a simple hedge/canopy model. The default spawn is just before it. |
| 3D verge | `src/world/forest.ts`, `biome.ts` | Photo cut-out weeds and bark-textured trunks in the first few metres, for real parallax and to hide the walls' bases. Three biomes (broadleaf, pine, clearing). |
| Ground | `src/world/terrainMesh.ts` | Photo-scanned gravel, rut mud and forest floor layered in the shader by distance-to-centreline, with puddles reflecting the sky. |
| Rendering | `src/main.ts`, `src/render/post.ts` | Dashcam view over the bonnet, with a camera pass: lens distortion, chromatic aberration, speed blur, grain. The car stays sharp. |
| Car visuals | `src/vehicle/carModel.ts` | glTF car; from the dashcam you see its bonnet. Wheels follow the physics suspension, steering and spin. |

### Frame-rate tricks in use

- Almost all of the forest is photographs on a couple of thousand quads: one draw call per strip for the whole stage.
- 3D plants exist only in the first few metres beside the road, baked into two static meshes per ~40 m.
- Chunks are culled by distance and frustum; fog hides the cut-off.
- Foliage is alpha-tested with alpha-to-coverage (no sorting, no blending).
- No shadow maps — it's an overcast day; occlusion is baked into vertex colours and the ground shader.
- The world renders to a target whose resolution scales automatically to hold 60 fps.

### Assets

The splat scans are by **Paolo Tosolini**, licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), from
SuperSplat: [“Get lost in the alleys of historical Muggia, Italy”](https://superspl.at/scene/44a2f8cc) and
[“Port of Hvar, Croatia”](https://superspl.at/scene/b0eb0d93). `public/splats/*` holds two detail levels of each,
repackaged as `.sog` files and otherwise unmodified, plus driving data derived from them. Muggia is shown at 1.5×
its real size, because its pedestrian alleys are too narrow for a car otherwise.

The car is **“Ferrari 458 Italia” by vicent091036** ([Sketchfab](https://sketchfab.com/models/57bf6cc56931426e87494f554df1dab6)),
taken from the three.js examples (`public/models`); check its Sketchfab licence before any commercial use.

Everything else photographic comes from [Poly Haven](https://polyhaven.com) (CC0): ground and bark scans in
`public/textures`, and panorama-derived strips and cut-outs in `public/photo`. To rebuild the latter, download the
tonemapped 8K JPGs of `lush_dirt_path`, `whipple_creek_regional_park_04`, `misty_pines` and `niederwihl_forest`
into a folder and run `python3 tools/build_photo_assets.py <folder>` (needs numpy and Pillow).

### Using a real splat capture

Train a scene from footage of a real road (any 3DGS tool), export `.spz` / `.ply` / `.splat`, drop it in
`public/splats/` and add `public/splats/stage.json`:

```json
{ "url": "road.spz", "trackIndex": 1200, "position": [0, 0, 0], "rotation": [0, 0, 0], "scale": 1 }
```

`position` (metres) and `rotation` (radians) are relative to the road at that track sample. The panorama bubble is
only a stand-in: it is exact from its capture point and stretches as you move away, because one photo carries no
real depth.

## Not done yet

True per-pixel depth for the photos (slice depths are guessed from darkness and haze, and strips repeat every
15–100 m), a rally car model (the current one is a road car), bloom, audio, co-driver/pacenotes, timing,
dust and rain effects, wet-road reflections, manual gearbox, damage.
