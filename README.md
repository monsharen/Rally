# Rally

A browser rally game: WebGL, cockpit view, photo-real Gaussian-splat scenery, and a car that moves like a car.

Play: https://monsharen.github.io/Rally/

**Stages** — the default is a drivable Gaussian-splat scan of the harbour front in Hvar, Croatia. `?stage=forest`
loads the generated gravel forest stage.

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # headless physics tests
npm run build      # typecheck + production bundle in dist/
```

**Controls** — `W/S` or `↑/↓` throttle / brake (hold brake at a stop to reverse) · `A/D` or `←/→` steer ·
`Space` handbrake · `C` cockpit / chase camera · `R` reset to the road · gamepads work (stick, triggers, A = handbrake).

**Phone** — hold it sideways: press the right half of the screen to accelerate, the left half to brake (hold at a
stop to reverse), and turn the phone like a steering wheel. `CAM` / `RESET` buttons are top right.

**Deploy** — `.github/workflows/pages.yml` builds and publishes to GitHub Pages on every push
(Settings → Pages → Source must be set to "GitHub Actions").

**URL options** — `?auto` autopilot · `?lod=2` / `?lod=3` splat detail for the harbour (1.7 M / 0.85 M splats;
phones default to 3) · forest stage only: `?seed=12`, `?start=800`, `?splat=0`, `?splat=3072` ·
`?chase` start in chase view · `?scale=1` fixed render scale (turns dynamic resolution off).

## How it's put together

| Area | Where | Notes |
| --- | --- | --- |
| Stages | `src/stages/` | `splatStreet.ts`: a captured splat scene with physics ground derived from the scan. `forest.ts`: the generated gravel stage. Both implement `Stage`. |
| Scan ground | `tools/build_splat_stage.py`, `src/world/heightGrid.ts` | Finds the scanned floor, marks anything standing on it (or unscanned, like the sea) as walls, and fits a drive line; the game loads the result as a heightfield. |
| Forest stage | `src/world/track.ts`, `terrain.ts` | Seeded closed spline, carved into a 1 km² heightmap (flat bed, banks, natural ground beyond). |
| Physics | `src/vehicle/car.ts` | Rapier rigid body at 120 Hz with our own model on top: ray suspension with bump stops and anti-roll bars, combined-slip tyres tuned for loose surfaces, per-wheel spin, 4WD drivetrain with torque curve and sequential auto box, surface-dependent grip. |
| Photo forest | `src/world/photoWalls.ts`, `tools/build_photo_assets.py` | Real forest panoramas unrolled into true-scale strips and cut into tree-sized slices. Each slice stands on its own card at its own depth, turned to face oncoming traffic, with a continuous back wall behind; sky keyed out in the shader. |
| Gaussian splats | `src/world/splatStage.ts` | [Spark](https://sparkjs.dev) splat renderer. Loads a captured scene from `public/splats/stage.json` if present; otherwise builds a ~70 m "panorama bubble" from one real 360° photo projected onto our terrain and a simple hedge/canopy model. The default spawn is just before it. |
| 3D verge | `src/world/forest.ts`, `biome.ts` | Photo cut-out weeds and bark-textured trunks in the first few metres, for real parallax and to hide the walls' bases. Three biomes (broadleaf, pine, clearing). |
| Ground | `src/world/terrainMesh.ts` | Photo-scanned gravel, rut mud and forest floor layered in the shader by distance-to-centreline, with puddles reflecting the sky. |
| Rendering | `src/main.ts`, `src/render/post.ts` | Overcast HDR lighting, ACES tone mapping, and a camera pass: lens distortion, chromatic aberration, speed blur, grain. The car interior stays sharp. |
| Car visuals | `src/vehicle/carModel.ts` | glTF car with full interior; wheels follow the physics suspension, steering and spin. |

### Frame-rate tricks in use

- Almost all of the forest is photographs on a couple of thousand quads: one draw call per strip for the whole stage.
- 3D plants exist only in the first few metres beside the road, baked into two static meshes per ~40 m.
- Chunks are culled by distance and frustum; fog hides the cut-off.
- Foliage is alpha-tested with alpha-to-coverage (no sorting, no blending).
- No shadow maps — it's an overcast day; occlusion is baked into vertex colours and the ground shader.
- The world renders to a target whose resolution scales automatically to hold 60 fps.

### Assets

The harbour scan is **“Port of Hvar, Croatia” by Paolo Tosolini**, licensed
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), from [SuperSplat](https://superspl.at/scene/b0eb0d93)
(captured with XGRIDS PortalCam). `public/splats/hvar` holds two of its detail levels repackaged as `.sog` files,
unmodified apart from that, plus ground data derived from it.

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
