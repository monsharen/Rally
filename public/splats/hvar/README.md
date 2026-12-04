# Port of Hvar, Croatia

Gaussian-splat scan by **Paolo Tosolini**, captured with XGRIDS PortalCam, published on SuperSplat:
https://superspl.at/scene/b0eb0d93 — licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

- `2_*.sog` (1.7 M splats) and `3_*.sog` (0.85 M splats): two of the scene's published levels of detail, and
  `env.sog`, its distant environment. Each is the original chunk's files zipped into a `.sog`; the splat data is
  unchanged.
- `ground.bin`, `ground.json`: driving surface derived from the scan by `tools/build_splat_stage.py`.
