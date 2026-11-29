import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const $ = (selector) => document.querySelector(selector);
const canvas = $('#universe');
const isCompact = window.matchMedia('(max-width: 760px)').matches;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const defaults = {
  brightness: 1.35,
  temperature: 7200,
  gravity: 1,
  particles: 75,
  rotation: 0.65,
  exposure: 1.1,
  lensing: true,
  autoCruise: !reducedMotion,
  paused: false,
};

const state = { ...defaults, time: 0, preset: 'amber' };
const palettes = {
  amber: { inner: '#ff5f18', mid: '#ed7b32', hot: '#ffe2b0', accent: '#ff9b52' },
  ice: { inner: '#247cff', mid: '#69d8ff', hot: '#e5fbff', accent: '#67cfff' },
  nebula: { inner: '#7c35ff', mid: '#ed6acb', hot: '#ffe2ff', accent: '#d58bff' },
};

let renderer;
let scene;
let camera;
let controls;
let composer;
let bloomPass;
let particleGeometry;
let particleSystem;
let pixelRatio = Math.min(window.devicePixelRatio || 1, isCompact ? 1.25 : 1.5);
let raySteps = isCompact ? 96 : 128;
let particleCount = isCompact ? 9000 : 18000;
let viewTween = null;
let toastTimer;
let lastFrame = performance.now();
let fpsFrames = 0;
let fpsStarted = performance.now();
let lowFpsSeconds = 0;

const loadingMessage = $('#loadingMessage');
const loadingProgress = $('#loadingProgress');
loadingProgress.style.width = '22%';

function fail(message) {
  loadingMessage.textContent = message;
  loadingProgress.style.width = '100%';
  loadingProgress.style.background = '#b14d35';
  $('#liveLabel').textContent = '渲染不可用';
}

try {
  renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: true,
  });
} catch (error) {
  fail('无法初始化 WebGL，请使用支持硬件加速的现代浏览器');
  throw error;
}

renderer.setPixelRatio(pixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.setClearColor(0x000000, 1);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = state.exposure;
renderer.outputColorSpace = THREE.SRGBColorSpace;

scene = new THREE.Scene();
camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.1, 100);
const defaultCameraPosition = new THREE.Vector3(0, 4.6, 12.2);
camera.position.copy(defaultCameraPosition);
camera.lookAt(0, 0, 0);

controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.055;
controls.enablePan = false;
controls.rotateSpeed = 0.45;
controls.zoomSpeed = 0.7;
controls.minDistance = 7.6;
controls.maxDistance = 19;
controls.minPolarAngle = 0.16;
controls.maxPolarAngle = Math.PI - 0.16;
controls.autoRotate = state.autoCruise;
controls.autoRotateSpeed = 0.24;
controls.target.set(0, 0, 0);
controls.update();

const uniforms = {
  uTime: { value: 0 },
  uResolution: { value: new THREE.Vector2() },
  uCameraPosition: { value: new THREE.Vector3() },
  uCameraRight: { value: new THREE.Vector3(1, 0, 0) },
  uCameraUp: { value: new THREE.Vector3(0, 1, 0) },
  uCameraForward: { value: new THREE.Vector3(0, 0, -1) },
  uTanHalfFov: { value: Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)) },
  uBrightness: { value: state.brightness },
  uTemperature: { value: (state.temperature - 2500) / 9500 },
  uGravity: { value: state.gravity },
  uLensing: { value: 1 },
  uSteps: { value: raySteps },
  uColorInner: { value: new THREE.Color(palettes.amber.inner) },
  uColorMid: { value: new THREE.Color(palettes.amber.mid) },
  uColorHot: { value: new THREE.Color(palettes.amber.hot) },
};

const targetColors = {
  inner: new THREE.Color(palettes.amber.inner),
  mid: new THREE.Color(palettes.amber.mid),
  hot: new THREE.Color(palettes.amber.hot),
};

const backgroundMaterial = new THREE.ShaderMaterial({
  uniforms,
  depthTest: false,
  depthWrite: false,
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = vec4(position.xy, 1.0, 1.0);
    }
  `,
  fragmentShader: /* glsl */`
    precision highp float;

    varying vec2 vUv;
    uniform float uTime;
    uniform vec2 uResolution;
    uniform vec3 uCameraPosition;
    uniform vec3 uCameraRight;
    uniform vec3 uCameraUp;
    uniform vec3 uCameraForward;
    uniform float uTanHalfFov;
    uniform float uBrightness;
    uniform float uTemperature;
    uniform float uGravity;
    uniform float uLensing;
    uniform int uSteps;
    uniform vec3 uColorInner;
    uniform vec3 uColorMid;
    uniform vec3 uColorHot;

    #define PI 3.14159265359
    #define DISK_INNER 2.72
    #define DISK_OUTER 6.45

    float hash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    vec2 hash22(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.xx + p3.yz) * p3.zy);
    }

    float noise2(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x),
                 mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0)), f.x), f.y);
    }

    float fbm(vec2 p) {
      float value = 0.0;
      float amplitude = 0.5;
      mat2 turn = mat2(0.80, 0.60, -0.60, 0.80);
      for (int i = 0; i < 4; i++) {
        value += amplitude * noise2(p);
        p = turn * p * 2.03 + 17.1;
        amplitude *= 0.5;
      }
      return value;
    }

    vec3 starLayer(vec3 direction, float scale, float threshold, float intensity) {
      vec2 sphere = vec2(atan(direction.z, direction.x) / (2.0 * PI) + 0.5,
                         asin(clamp(direction.y, -1.0, 1.0)) / PI + 0.5);
      vec2 grid = sphere * vec2(scale, scale * 0.5);
      vec2 cell = floor(grid);
      vec2 local = fract(grid);
      vec2 random = hash22(cell);
      float seed = hash12(cell + 19.7);
      vec2 center = 0.15 + random * 0.7;
      float distanceToStar = length(local - center);
      float size = mix(0.035, 0.12, hash12(cell + 4.2));
      float core = 1.0 - smoothstep(0.0, size, distanceToStar);
      float glow = exp(-distanceToStar * 38.0) * 0.32;
      float exists = step(threshold, seed);
      float twinkle = 0.82 + 0.18 * sin(uTime * (0.6 + seed) + seed * 80.0);
      vec3 tint = mix(vec3(0.62, 0.76, 1.0), vec3(1.0, 0.79, 0.57), hash12(cell + 8.1));
      return tint * (core * 2.8 + glow) * exists * twinkle * intensity;
    }

    vec3 deepSpace(vec3 direction) {
      float cloud = fbm(direction.xz * 4.2 + direction.y * 1.7);
      float detail = fbm(direction.xy * 10.0 - direction.z * 3.0);
      float galacticBand = exp(-pow((direction.y + direction.x * 0.22) * 3.4, 2.0));
      float dust = smoothstep(0.38, 0.82, cloud) * galacticBand;
      vec3 color = vec3(0.0014, 0.0019, 0.0038);
      color += vec3(0.014, 0.009, 0.026) * dust;
      color += vec3(0.004, 0.010, 0.020) * pow(detail, 3.0);
      color += starLayer(direction, 430.0, 0.982, 0.85);
      color += starLayer(direction, 185.0, 0.990, 1.25);
      return color;
    }

    void main() {
      vec2 screen = (gl_FragCoord.xy - 0.5 * uResolution) / uResolution.y;
      vec3 rayOrigin = uCameraPosition;
      vec3 rayDirection = normalize(uCameraForward + uTanHalfFov *
        (screen.x * uCameraRight + screen.y * uCameraUp));

      vec3 angularMomentum = cross(rayOrigin, rayDirection);
      float impactSquared = dot(angularMomentum, angularMomentum);
      float gravityFactor = 1.5 * impactSquared * uGravity * uLensing;
      vec3 position = rayOrigin;
      vec3 color = vec3(0.0);
      float transmission = 1.0;
      float captured = 0.0;

      for (int i = 0; i < 128; i++) {
        if (i >= uSteps || transmission < 0.012) break;

        float radius = length(position);
        if (radius < 1.0) {
          captured = 1.0;
          break;
        }
        if (radius > 19.0 && dot(position, rayDirection) > 0.0) break;

        float stepLength = clamp(radius * 0.045, 0.024, 0.52);
        float radiusSquared = max(radius * radius, 0.1);
        vec3 acceleration = -position * gravityFactor / pow(radiusSquared, 2.5);
        vec3 nextDirection = normalize(rayDirection + acceleration * stepLength);
        vec3 nextPosition = position + nextDirection * stepLength;

        if (position.y * nextPosition.y < 0.0) {
          float crossing = position.y / (position.y - nextPosition.y);
          vec3 hit = mix(position, nextPosition, crossing);
          float diskRadius = length(hit.xz);

          if (diskRadius > DISK_INNER && diskRadius < DISK_OUTER) {
            float radial = (diskRadius - DISK_INNER) / (DISK_OUTER - DISK_INNER);
            float angle = atan(hit.z, hit.x);
            float orbitalSpeed = 1.8 / pow(diskRadius, 1.5);
            float swirl = angle - uTime * orbitalSpeed;
            vec2 flow = vec2(diskRadius * 2.2, swirl * 2.8);
            float turbulence = fbm(flow * 2.1);
            float fineNoise = noise2(flow * 9.0 + uTime * 0.08);
            float filaments = smoothstep(0.24, 0.78, turbulence);
            float rings = 0.5 + 0.5 * sin(diskRadius * 23.0 - turbulence * 8.0 - uTime * 1.4);
            float density = (0.30 + 0.70 * filaments) * (0.68 + 0.32 * rings);
            density *= 0.82 + 0.18 * fineNoise;
            density *= smoothstep(DISK_INNER, DISK_INNER + 0.28, diskRadius);
            density *= 1.0 - smoothstep(DISK_OUTER - 1.25, DISK_OUTER, diskRadius);

            float heat = pow(clamp(1.0 - radial, 0.0, 1.0), 1.7);
            vec3 diskColor = mix(uColorMid, uColorInner, smoothstep(0.05, 0.78, heat));
            diskColor = mix(diskColor, uColorHot, pow(heat, 3.2) * (0.35 + uTemperature * 0.65));

            vec3 velocity = normalize(vec3(-hit.z, 0.0, hit.x));
            float doppler = clamp(1.0 + 0.48 * dot(velocity, -rayDirection), 0.52, 1.68);
            doppler = pow(doppler, 2.8);
            float energy = density * uBrightness * (0.62 + heat * 2.1) * doppler;
            color += transmission * diskColor * min(energy, 4.8) * 2.25;

            float opacity = clamp(density * 0.84, 0.0, 0.88);
            transmission *= 1.0 - opacity;
          }
        }

        position = nextPosition;
        rayDirection = nextDirection;
      }

      if (captured < 0.5) {
        color += transmission * deepSpace(rayDirection);
        float ringRadius = 2.598 / sqrt(max(uGravity, 0.1));
        float impact = sqrt(impactSquared);
        float photonRing = exp(-pow((impact - ringRadius) / 0.052, 2.0));
        float lensHalo = exp(-abs(impact - ringRadius) * 4.2) * 0.045;
        float ringEnergy = (photonRing * 0.72 + lensHalo) * uLensing * uBrightness;
        color += mix(uColorMid, uColorHot, 0.42) * ringEnergy;
      }

      float edgeShade = 1.0 - smoothstep(0.45, 1.35, length(screen)) * 0.18;
      gl_FragColor = vec4(color * edgeShade, 1.0);
    }
  `,
});

const background = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), backgroundMaterial);
background.frustumCulled = false;
background.renderOrder = -1000;
scene.add(background);

const horizon = new THREE.Mesh(
  new THREE.SphereGeometry(1, 64, 48),
  new THREE.MeshBasicMaterial({ color: 0x000000 }),
);
horizon.renderOrder = 0;
scene.add(horizon);

function createOrbitalParticles() {
  const positions = new Float32Array(particleCount * 3);
  const radii = new Float32Array(particleCount);
  const angles = new Float32Array(particleCount);
  const speeds = new Float32Array(particleCount);
  const sizes = new Float32Array(particleCount);
  const heats = new Float32Array(particleCount);
  const seeds = new Float32Array(particleCount);

  for (let i = 0; i < particleCount; i++) {
    const innerStream = Math.random() < 0.24;
    const radius = innerStream
      ? 2.5 + Math.pow(Math.random(), 1.8) * 1.25
      : 2.85 + Math.pow(Math.random(), 0.72) * 3.5;
    radii[i] = radius;
    angles[i] = Math.random() * Math.PI * 2;
    speeds[i] = 1.65 / Math.pow(radius, 1.5) * (0.92 + Math.random() * 0.16);
    sizes[i] = 0.7 + Math.pow(Math.random(), 3) * 2.2;
    heats[i] = THREE.MathUtils.clamp(1 - (radius - 2.5) / 3.9 + (Math.random() - 0.5) * 0.22, 0, 1);
    seeds[i] = Math.random();
  }

  particleGeometry = new THREE.BufferGeometry();
  particleGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  particleGeometry.setAttribute('aRadius', new THREE.BufferAttribute(radii, 1));
  particleGeometry.setAttribute('aAngle', new THREE.BufferAttribute(angles, 1));
  particleGeometry.setAttribute('aSpeed', new THREE.BufferAttribute(speeds, 1));
  particleGeometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  particleGeometry.setAttribute('aHeat', new THREE.BufferAttribute(heats, 1));
  particleGeometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
  particleGeometry.setDrawRange(0, Math.floor(particleCount * state.particles / 100));

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: uniforms.uTime,
      uPixelRatio: { value: pixelRatio },
      uBrightness: uniforms.uBrightness,
      uColorMid: uniforms.uColorMid,
      uColorHot: uniforms.uColorHot,
    },
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */`
      attribute float aRadius;
      attribute float aAngle;
      attribute float aSpeed;
      attribute float aSize;
      attribute float aHeat;
      attribute float aSeed;
      uniform float uTime;
      uniform float uPixelRatio;
      uniform vec3 uColorMid;
      uniform vec3 uColorHot;
      varying vec3 vColor;
      varying float vAlpha;

      void main() {
        float angle = aAngle + uTime * aSpeed;
        float ripple = sin(angle * 5.0 + aSeed * 31.0 + uTime * 0.35) * 0.012;
        float thickness = (0.018 + aRadius * 0.008) * (aSeed - 0.5);
        vec3 transformed = vec3(cos(angle) * aRadius, thickness + ripple, sin(angle) * aRadius);
        vec4 viewPosition = modelViewMatrix * vec4(transformed, 1.0);
        gl_Position = projectionMatrix * viewPosition;
        gl_PointSize = clamp(aSize * uPixelRatio * (25.0 / -viewPosition.z), 1.0, 5.5 * uPixelRatio);
        vColor = mix(uColorMid, uColorHot, pow(aHeat, 2.0)) * (0.7 + aHeat * 1.2);
        vAlpha = 0.32 + aHeat * 0.55;
      }
    `,
    fragmentShader: /* glsl */`
      precision highp float;
      uniform float uBrightness;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        vec2 point = gl_PointCoord - 0.5;
        float radius = length(point);
        if (radius > 0.5) discard;
        float glow = exp(-radius * radius * 13.0) * (1.0 - smoothstep(0.34, 0.5, radius));
        gl_FragColor = vec4(vColor * uBrightness * 1.35, glow * vAlpha);
      }
    `,
  });

  particleSystem = new THREE.Points(particleGeometry, material);
  particleSystem.frustumCulled = false;
  particleSystem.renderOrder = 2;
  scene.add(particleSystem);
}

createOrbitalParticles();
loadingProgress.style.width = '58%';

composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
bloomPass = new UnrealBloomPass(
  new THREE.Vector2(window.innerWidth, window.innerHeight),
  isCompact ? 0.2 : 0.26,
  0.34,
  1.45,
);
composer.addPass(bloomPass);
composer.addPass(new OutputPass());

function resize() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  if (!width || !height) return;
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(width, height, false);
  composer.setPixelRatio(pixelRatio);
  composer.setSize(width, height);
  renderer.getDrawingBufferSize(uniforms.uResolution.value);
  if (particleSystem) particleSystem.material.uniforms.uPixelRatio.value = pixelRatio;
}

resize();
window.addEventListener('resize', resize, { passive: true });

function setRangeFill(input) {
  const progress = (Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min)) * 100;
  input.style.setProperty('--fill', `${progress}%`);
}

const rangeConfig = {
  brightness: { format: (value) => value.toFixed(2) },
  temperature: { format: (value) => `${Math.round(value).toLocaleString('en-US')} K` },
  gravity: { format: (value) => `${value.toFixed(2)} ×` },
  particles: { format: (value) => `${Math.round(value)}%` },
  rotation: { format: (value) => `${value.toFixed(2)} ×` },
  exposure: { format: (value) => `${value.toFixed(2)} EV` },
};

function syncRange(name) {
  const input = $(`#${name}`);
  const output = $(`#${name}Value`);
  input.value = state[name];
  output.value = rangeConfig[name].format(state[name]);
  output.textContent = rangeConfig[name].format(state[name]);
  setRangeFill(input);
}

function applyParameters() {
  uniforms.uBrightness.value = state.brightness;
  uniforms.uTemperature.value = (state.temperature - 2500) / 9500;
  uniforms.uGravity.value = state.gravity;
  renderer.toneMappingExposure = state.exposure;
  if (particleGeometry) {
    particleGeometry.setDrawRange(0, Math.floor(particleCount * state.particles / 100));
  }
}

Object.keys(rangeConfig).forEach((name) => {
  const input = $(`#${name}`);
  syncRange(name);
  input.addEventListener('input', () => {
    state[name] = Number(input.value);
    syncRange(name);
    applyParameters();
  });
});

$('#lensing').checked = state.lensing;
$('#autoCruise').checked = state.autoCruise;
$('#lensing').addEventListener('change', (event) => {
  state.lensing = event.target.checked;
});
$('#autoCruise').addEventListener('change', (event) => {
  state.autoCruise = event.target.checked;
  controls.autoRotate = state.autoCruise && !state.paused && !viewTween;
});

function setPreset(name, notify = false) {
  const palette = palettes[name];
  if (!palette) return;
  state.preset = name;
  targetColors.inner.set(palette.inner);
  targetColors.mid.set(palette.mid);
  targetColors.hot.set(palette.hot);
  document.documentElement.style.setProperty('--accent', palette.accent);
  document.documentElement.style.setProperty('--accent-soft', `${palette.accent}20`);
  document.querySelectorAll('.preset').forEach((button) => {
    const active = button.dataset.preset === name;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  if (notify) showToast(`已切换至${({ amber: '琥珀', ice: '冰蓝', nebula: '星云' })[name]}光谱`);
}

document.querySelectorAll('.preset').forEach((button) => {
  button.addEventListener('click', () => setPreset(button.dataset.preset));
});

function setPanel(open) {
  document.body.classList.toggle('panel-closed', !open);
  $('#panelTrigger').setAttribute('aria-expanded', String(open));
}

$('#panelClose').addEventListener('click', () => setPanel(false));
$('#panelTrigger').addEventListener('click', () => setPanel(true));
if (isCompact) setPanel(false);

function showToast(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('show'), 2400);
}

function setPaused(paused) {
  state.paused = paused;
  $('#pauseButton').classList.toggle('paused', paused);
  $('#pauseButton').setAttribute('aria-label', paused ? '继续模拟' : '暂停模拟');
  $('#liveLabel').textContent = paused ? '模拟已暂停' : '实时模拟';
  $('.live-dot').classList.toggle('paused', paused);
  controls.autoRotate = state.autoCruise && !paused && !viewTween;
}

$('#pauseButton').addEventListener('click', () => setPaused(!state.paused));

function resetView() {
  viewTween = {
    from: camera.position.clone(),
    started: performance.now(),
    duration: reducedMotion ? 1 : 950,
  };
  controls.autoRotate = false;
  showToast('视角已重置');
}

$('#resetViewButton').addEventListener('click', resetView);
canvas.addEventListener('dblclick', resetView);

$('#resetParameters').addEventListener('click', () => {
  Object.assign(state, defaults);
  Object.keys(rangeConfig).forEach(syncRange);
  $('#lensing').checked = state.lensing;
  $('#autoCruise').checked = state.autoCruise;
  setPaused(false);
  setPreset('amber');
  applyParameters();
  showToast('已恢复默认参数');
});

function toggleCinema() {
  const active = document.body.classList.toggle('cinematic');
  $('#cinemaButton').setAttribute('aria-label', active ? '退出沉浸模式' : '进入沉浸模式');
  if (active) $('#exitCinema').focus({ preventScroll: true });
  else $('#cinemaButton').focus({ preventScroll: true });
}

$('#cinemaButton').addEventListener('click', toggleCinema);
$('#exitCinema').addEventListener('click', toggleCinema);

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    showToast('当前浏览器不允许进入全屏');
  }
}

$('#fullscreenButton').addEventListener('click', toggleFullscreen);

$('#captureButton').addEventListener('click', () => {
  composer.render();
  canvas.toBlob((blob) => {
    if (!blob) {
      showToast('截图失败，请重试');
      return;
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `singularity-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('当前画面已保存为 PNG');
  }, 'image/png');
});

window.addEventListener('keydown', (event) => {
  if (event.target.matches('input, button, a, textarea, select')) return;
  if (event.code === 'Space') {
    event.preventDefault();
    setPaused(!state.paused);
  } else if (event.key.toLowerCase() === 'r') {
    resetView();
  } else if (event.key.toLowerCase() === 'h') {
    toggleCinema();
  } else if (event.key.toLowerCase() === 'f') {
    toggleFullscreen();
  } else if (event.key === 'Escape' && document.body.classList.contains('cinematic')) {
    toggleCinema();
  }
});

controls.addEventListener('start', () => {
  viewTween = null;
});

function updateCameraUniforms() {
  camera.updateMatrixWorld();
  uniforms.uCameraPosition.value.copy(camera.position);
  uniforms.uCameraRight.value.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
  uniforms.uCameraUp.value.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
  uniforms.uCameraForward.value.setFromMatrixColumn(camera.matrixWorld, 2).negate().normalize();
}

function updateQuality(fps, now) {
  if (now < 8000) return;
  if (fps < 27 && (pixelRatio > 1 || raySteps > 80)) {
    lowFpsSeconds++;
    if (lowFpsSeconds >= 3) {
      if (pixelRatio > 1) pixelRatio = Math.max(1, pixelRatio - 0.25);
      else if (raySteps > 80) {
        raySteps = Math.max(80, raySteps - 16);
        uniforms.uSteps.value = raySteps;
      }
      bloomPass.strength = Math.max(0.18, bloomPass.strength - 0.03);
      $('#qualityLabel').textContent = pixelRatio <= 1 && raySteps <= 96 ? 'BALANCED' : 'ADAPTIVE';
      lowFpsSeconds = 0;
      resize();
    }
  } else {
    lowFpsSeconds = 0;
  }
}

function animate(now) {
  requestAnimationFrame(animate);
  if (!window.innerWidth || !window.innerHeight) return;
  const delta = Math.min((now - lastFrame) / 1000, 0.05);
  lastFrame = now;

  if (!state.paused) state.time += delta * state.rotation;
  uniforms.uTime.value = state.time;
  uniforms.uLensing.value = THREE.MathUtils.damp(uniforms.uLensing.value, state.lensing ? 1 : 0, 5, delta);

  const colorDamping = 1 - Math.exp(-delta * 4.5);
  uniforms.uColorInner.value.lerp(targetColors.inner, colorDamping);
  uniforms.uColorMid.value.lerp(targetColors.mid, colorDamping);
  uniforms.uColorHot.value.lerp(targetColors.hot, colorDamping);

  if (viewTween) {
    const progress = Math.min((now - viewTween.started) / viewTween.duration, 1);
    const eased = 1 - Math.pow(1 - progress, 3);
    camera.position.lerpVectors(viewTween.from, defaultCameraPosition, eased);
    if (progress >= 1) {
      viewTween = null;
      controls.autoRotate = state.autoCruise && !state.paused;
    }
  }

  controls.update(delta);
  updateCameraUniforms();
  composer.render(delta);

  fpsFrames++;
  if (now - fpsStarted >= 1000) {
    const fps = Math.round(fpsFrames * 1000 / (now - fpsStarted));
    $('#fps').textContent = `${fps} FPS`;
    updateQuality(fps, now);
    fpsFrames = 0;
    fpsStarted = now;
  }
}

window.__singularity = {
  getState: () => ({ ...state }),
  getDiagnostics: () => ({
    webgl: renderer.capabilities.isWebGL2,
    drawCalls: renderer.info.render.calls,
    triangles: renderer.info.render.triangles,
    points: renderer.info.render.points,
    pixelRatio,
    raySteps,
    camera: camera.position.toArray(),
    particleDrawCount: particleGeometry.drawRange.count,
    cameraForward: uniforms.uCameraForward.value.toArray(),
    horizonPosition: horizon.position.toArray(),
  }),
  setPreset,
  resetView,
};

applyParameters();
updateCameraUniforms();
if (window.innerWidth && window.innerHeight) composer.render(0);
lastFrame = performance.now();
window.__singularityBooted = true;
loadingProgress.style.width = '100%';
document.body.classList.add('is-ready');
window.dispatchEvent(new CustomEvent('singularity:ready'));
requestAnimationFrame(animate);
