import { BackSide, Mesh, PMREMGenerator, Scene, ShaderMaterial, SphereGeometry, type Texture, type WebGLRenderer } from 'three';

/** Prefiltered environment map of a bright overcast sky over dark ground, for image-based lighting. */
export function createSkyEnvironment(renderer: WebGLRenderer): Texture {
  const scene = new Scene();
  scene.add(
    new Mesh(
      new SphereGeometry(10, 32, 16),
      new ShaderMaterial({
        side: BackSide,
        vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: /* glsl */ `
          varying vec3 vDir;
          void main() {
            float h = normalize(vDir).y;
            vec3 sky = mix(vec3(1.5, 1.6, 1.6), vec3(2.6, 2.7, 2.75), smoothstep(0.0, 0.7, h));
            // A dark band of trees around the horizon, then forest floor below.
            vec3 trees = vec3(0.05, 0.075, 0.04);
            vec3 col = mix(trees, sky, smoothstep(0.12, 0.45, h));
            gl_FragColor = vec4(col, 1.0);
          }`,
      }),
    ),
  );
  const pmrem = new PMREMGenerator(renderer);
  const env = pmrem.fromScene(scene, 0.02).texture;
  pmrem.dispose();
  return env;
}
