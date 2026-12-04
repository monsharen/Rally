# Rally

A browser rally game: WebGL, cockpit view, narrow gravel forest stages, and a car that moves like a car.

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # headless physics tests
npm run build      # typecheck + production bundle in dist/
```

**Controls** — `W/S` or `↑/↓` throttle / brake (hold brake at a stop to reverse) · `A/D` or `←/→` steer ·
`Space` handbrake · `C` cockpit / chase camera · `R` reset to the road · gamepads work (stick, triggers, A = handbrake).

**URL options** — `?seed=12` different stage · `?start=800` spawn further along · `?auto` autopilot ·
`?chase` start in chase view · `?scale=1` fixed render scale (turns dynamic resolution off).

## How it's put together

| Area | Where | Notes |
| --- | --- | --- |
| Stage | `src/world/track.ts`, `terrain.ts` | Seeded closed spline, carved into a 1 km² heightmap (flat bed, banks, natural ground beyond). |
| Physics | `src/vehicle/car.ts` | Rapier rigid body at 120 Hz with our own model on top: ray suspension with bump stops and anti-roll bars, combined-slip tyres tuned for loose surfaces, per-wheel spin, 4WD drivetrain with torque curve and sequential auto box, surface-dependent grip. |
| Forest | `src/world/forest.ts`, `biome.ts` | Three biomes along the stage (broadleaf tunnel, tall pine stand, clearing). |
| Ground | `src/world/terrainMesh.ts` | Road, ruts, puddles and verge are painted in the shader from distance-to-centreline, so visuals always match physics. |
| Rendering | `src/main.ts`, `src/render/post.ts` | Overcast HDR lighting, ACES tone mapping, radial speed blur that leaves the car interior sharp. |
| Car visuals | `src/vehicle/carModel.ts` | Placeholder made of boxes — to be replaced with a real model. |

### Frame-rate tricks in use

- Vegetation exists only in a corridor along the road; the dense front rows hide the emptiness behind.
- Each ~40 m of forest is baked into two static meshes (cards + trunks): two draw calls, no per-instance work.
- Chunks are culled by distance and frustum; fog hides the cut-off.
- Foliage is alpha-tested with alpha-to-coverage (no sorting, no blending), lit with a single up-facing normal.
- No shadow maps — it's an overcast day; occlusion is baked into vertex colours and the ground shader.
- The world renders to a target whose resolution scales automatically to hold 60 fps.
- All textures are generated procedurally at load, so there is nothing to download.

## Not done yet

Real car model and cockpit, photo-sourced foliage/ground textures, audio, co-driver/pacenotes, timing,
dust and rain effects, wet-road reflections, manual gearbox, damage.
