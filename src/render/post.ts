import { HalfFloatType, Mesh, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial, Vector2, WebGLRenderTarget, type WebGLRenderer } from 'three';

/**
 * World post-processing: the scene (minus the car) is rendered to an MSAA HDR target, then
 * resolved to the screen through a a camera emulation pass: lens distortion, chromatic aberration,
 * radial speed blur, vignette, sensor grain and tone mapping.
 * The target's resolution is scaled dynamically to hold frame rate.
 */
export class PostFX {
  readonly target: WebGLRenderTarget;
  private scene = new Scene();
  private camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private material: ShaderMaterial;
  private scale = 1;
  private width = 1;
  private height = 1;
  private frameAvg = 16;
  private sinceAdjust = 0;

  constructor(private renderer: WebGLRenderer, private fixedScale: number | null = null, displayReferred = false) {
    if (fixedScale !== null) this.scale = fixedScale;
    this.target = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: 4 });
    this.material = new ShaderMaterial({
      uniforms: {
        tScene: { value: this.target.texture },
        uBlur: { value: 0 },
        uCenter: { value: new Vector2(0.5, 0.5) },
        uTime: { value: 0 },
      },
      depthTest: false,
      depthWrite: false,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D tScene;
        uniform float uBlur;
        uniform vec2 uCenter;
        varying vec2 vUv;
        const int SAMPLES = 16;
        uniform float uTime;
        // Action-camera lens: slight barrel distortion, with red/blue focused a touch apart.
        vec2 lens(vec2 uv, float k) {
          vec2 c = uv - 0.5;
          return 0.5 + c * (1.0 + k * dot(c, c)) / (1.0 + k * 0.5); // corners stay inside the frame
        }
        vec3 tap(vec2 uv) {
          return vec3(texture2D(tScene, lens(uv, 0.105)).r, texture2D(tScene, lens(uv, 0.10)).g, texture2D(tScene, lens(uv, 0.095)).b);
        }
        void main() {
          vec2 dir = vUv - uCenter;
          float r = length(dir);
          // Streak towards the vanishing point; the centre of view stays sharp.
          float amount = uBlur * smoothstep(0.04, 0.6, r);
          float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
          vec3 col = vec3(0.0);
          if (amount < 0.0005) {
            col = tap(vUv);
          } else {
            for (int i = 0; i < SAMPLES; i++) {
              float t = (float(i) + jitter) / float(SAMPLES);
              col += tap(vUv - dir * amount * t);
            }
            col /= float(SAMPLES);
          }
          col *= mix(1.0, 0.72, smoothstep(0.3, 0.95, length(vUv - 0.5)));
          // Sensor noise, stronger in the shadows.
          float grain = fract(sin(dot(gl_FragCoord.xy + uTime * 61.7, vec2(41.31, 289.17))) * 24634.63) - 0.5;
          col += grain * 0.035 * (0.25 + sqrt(max(col.g, 0.0)));
          gl_FragColor = vec4(max(col, 0.0), 1.0);
          #ifndef DISPLAY_REFERRED
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          #endif
        }`,
    });
    // Photo / splat scenery is already display-ready colour: pass it through untouched.
    if (displayReferred) this.material.defines = { DISPLAY_REFERRED: '' };
    this.scene.add(new Mesh(new PlaneGeometry(2, 2), this.material));
  }

  get resolutionScale(): number {
    return this.scale;
  }

  setSize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.target.setSize(Math.max(1, Math.round(width * this.scale)), Math.max(1, Math.round(height * this.scale)));
  }

  /** Feed frame times; nudges the internal resolution to stay near 60 fps. */
  adapt(frameMs: number): void {
    if (this.fixedScale !== null) return;
    this.frameAvg += (frameMs - this.frameAvg) * 0.08;
    this.sinceAdjust += frameMs;
    if (this.sinceAdjust < 600) return;
    this.sinceAdjust = 0;
    const next = this.frameAvg > 19.5 ? this.scale - 0.07 : this.frameAvg < 17.2 ? this.scale + 0.04 : this.scale;
    const clamped = Math.min(1, Math.max(0.55, next));
    if (clamped !== this.scale) {
      this.scale = clamped;
      this.setSize(this.width, this.height);
    }
  }

  /** Resolve the world target to the screen. */
  present(blur: number, centerX: number, centerY: number, time: number): void {
    this.material.uniforms.uTime.value = time;
    this.material.uniforms.uBlur.value = blur;
    this.material.uniforms.uCenter.value.set(centerX, centerY);
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.scene, this.camera);
  }
}
