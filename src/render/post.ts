import { HalfFloatType, Mesh, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial, Vector2, WebGLRenderTarget, type WebGLRenderer } from 'three';

/**
 * World post-processing: the scene (minus the car) is rendered to an MSAA HDR target, then
 * resolved to the screen through a radial speed blur + vignette + tone mapping.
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

  constructor(private renderer: WebGLRenderer, private fixedScale: number | null = null) {
    if (fixedScale !== null) this.scale = fixedScale;
    this.target = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: 4 });
    this.material = new ShaderMaterial({
      uniforms: {
        tScene: { value: this.target.texture },
        uBlur: { value: 0 },
        uCenter: { value: new Vector2(0.5, 0.5) },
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
        void main() {
          vec2 dir = vUv - uCenter;
          float r = length(dir);
          // Streak towards the vanishing point; the centre of view stays sharp.
          float amount = uBlur * smoothstep(0.04, 0.6, r);
          float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
          vec3 col = vec3(0.0);
          for (int i = 0; i < SAMPLES; i++) {
            float t = (float(i) + jitter) / float(SAMPLES);
            col += texture2D(tScene, vUv - dir * amount * t).rgb;
          }
          col /= float(SAMPLES);
          col *= mix(1.0, 0.7, smoothstep(0.3, 0.95, length(vUv - 0.5)));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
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
  present(blur: number, centerX: number, centerY: number): void {
    this.material.uniforms.uBlur.value = blur;
    this.material.uniforms.uCenter.value.set(centerX, centerY);
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.scene, this.camera);
  }
}
