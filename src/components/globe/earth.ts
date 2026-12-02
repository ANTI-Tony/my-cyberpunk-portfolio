import {
  BackSide,
  Group,
  Mesh,
  PerspectiveCamera,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  TextureLoader,
  Vector3,
  WebGLRenderer,
  type Texture,
} from 'three';
import { DEG, FOV, HOME, unitVector, verticalFov, yawFor } from './view';

// A textured Earth with an atmosphere halo, rotated by dragging and flown to places.
// The camera stays on the +Z axis; the globe itself yaws (about its polar axis) and pitches.

export interface LatLon {
  lat: number;
  lon: number;
}

export interface ScreenPoint {
  x: number;
  y: number;
  // Cosine between the surface normal and the direction to the camera; <= 0 means behind the globe.
  facing: number;
}

export interface EarthOptions {
  canvas: HTMLCanvasElement;
  points: LatLon[];
  night: boolean;
  reducedMotion: boolean;
  textureSize: '2k' | '4k';
  onFrame: (points: ScreenPoint[]) => void;
  onContextLost: () => void;
}

export interface Earth {
  // Resolves once the textures are loaded and the first frame is drawn.
  ready: Promise<void>;
  setSize(width: number, height: number): void;
  setNight(night: boolean): void;
  setActive(active: boolean): void;
  flyTo(point: LatLon): void;
  // Leaves the focused place and zooms back out, keeping the visitor's orientation.
  release(): void;
  // Back to the starting view; the globe resumes its slow spin.
  home(): void;
  zoomBy(factor: number): void;
  dispose(): void;
}

interface View {
  yaw: number;
  pitch: number;
  dist: number;
}

interface Flight {
  from: View;
  to: View;
  start: number;
  duration: number;
  lift: number;
  ease: (t: number) => number;
}

const FOCUS_DIST = 3.2;
const MIN_DIST = 1.8;
const MAX_DIST = 6.5;
const MAX_PITCH = 80 * DEG;
const PITCH_GIVE = 8 * DEG; // how far past the tilt limit a drag can stretch the globe
const DIST_GIVE = 0.35; // and how far past the zoom limits a pinch can
const SPIN = 0.05; // idle rotation, rad/s
const KEY_TURN = 70 * DEG; // rotation while an arrow key is held, rad/s
const KEY_ZOOM = 0.9; // zoom while + or − is held: e-foldings of distance per second
const KEY_RAMP = 0.08; // time constant, in seconds, of a held key coming up to that speed
const COAST = 3.5; // how fast a flick, or a released key, dies away (per second)
const SETTLE = 14; // how fast a stretch past a limit springs back (per second)
const HALO_RADIUS = 1.12;
const LIGHT = new Vector3(-0.5, 0.55, 0.67).normalize();

// Linear-space colours for the day side and for the city lights at night.
const THEMES = {
  day: { rim: new Vector3(0.24, 0.46, 1), halo: new Vector3(0.24, 0.48, 1), haloStrength: 0.55 },
  night: { rim: new Vector3(0.1, 0.2, 0.62), halo: new Vector3(0.16, 0.32, 0.95), haloStrength: 0.6 },
};

const vertexShader = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    vUv = uv;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalize(normalMatrix * normal);
    vView = -mv.xyz;
    gl_Position = projectionMatrix * mv;
  }
`;

const earthFragment = /* glsl */ `
  uniform sampler2D dayMap;
  uniform sampler2D nightMap;
  uniform float night;
  uniform vec3 lightDir;
  uniform vec3 rimColor;
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    vec3 n = normalize(vNormal);
    vec3 v = normalize(vView);
    float rim = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 2.5);

    vec3 day = texture2D(dayMap, vUv).rgb;
    float light = clamp(dot(n, lightDir) * 0.42 + 0.74, 0.0, 1.2);
    vec3 dayColor = mix(day * light, rimColor, rim * 0.5);

    vec3 lights = texture2D(nightMap, vUv).rgb;
    vec3 nightColor = lights * 1.15 + rimColor * rim * 0.5;

    gl_FragColor = vec4(mix(dayColor, nightColor, night), 1.0);
    #include <colorspace_fragment>
  }
`;

// Drawn on the back faces of a slightly larger sphere: opaque at the Earth's limb, fading to nothing at the edge.
const haloFragment = /* glsl */ `
  uniform vec3 color;
  uniform float strength;
  uniform float limb;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    float d = clamp(-dot(normalize(vNormal), normalize(vView)) / limb, 0.0, 1.0);
    gl_FragColor = vec4(color, pow(d, 3.2) * strength);
    #include <colorspace_fragment>
  }
`;

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const wrapAngle = (a: number) => a - 2 * Math.PI * Math.floor((a + Math.PI) / (2 * Math.PI));
const smooth = (t: number) => t * t * (3 - 2 * t);

// A CSS cubic-bezier(x1, y1, x2, y2) as a function of time, so the globe moves on the same curves as the page.
function cubicBezier(x1: number, y1: number, x2: number, y2: number) {
  const ax = 1 + 3 * (x1 - x2);
  const bx = 3 * (x2 - 2 * x1);
  const cx = 3 * x1;
  const ay = 1 + 3 * (y1 - y2);
  const by = 3 * (y2 - 2 * y1);
  const cy = 3 * y1;
  const x = (t: number) => ((ax * t + bx) * t + cx) * t;
  return (progress: number) => {
    if (progress <= 0) return 0;
    if (progress >= 1) return 1;
    // Newton's method for the curve parameter at this point in time, with bisection to fall back on.
    let t = progress;
    for (let i = 0; i < 8; i++) {
      const slope = (3 * ax * t + 2 * bx) * t + cx;
      if (Math.abs(slope) < 1e-6) break;
      t -= (x(t) - progress) / slope;
    }
    if (!(t >= 0 && t <= 1) || Math.abs(x(t) - progress) > 1e-4) {
      let lo = 0;
      let hi = 1;
      for (let i = 0; i < 24; i++) {
        t = (lo + hi) / 2;
        if (x(t) < progress) lo = t;
        else hi = t;
      }
    }
    return ((ay * t + by) * t + cy) * t;
  };
}

// The two curves the whole site moves on (--ease-out in globals.css is the first).
const easeOut = cubicBezier(0.23, 1, 0.32, 1); // a quick answer to a press
const easeInOut = cubicBezier(0.77, 0, 0.175, 1); // travelling from one view to another

// Rubber-banding, the way an iOS scroll view does it: pushed past a limit the value still follows the hand,
// by less and less, and never further than `give`.
const BAND = 0.55;

function stretched(raw: number, lo: number, hi: number, give: number) {
  const over = raw > hi ? raw - hi : raw < lo ? raw - lo : 0;
  if (!over) return raw;
  const shown = (Math.abs(over) * give * BAND) / (give + BAND * Math.abs(over));
  return (over > 0 ? hi : lo) + Math.sign(over) * shown;
}

// The inverse: where the hand would have to be for the value now showing.
function unstretched(shown: number, lo: number, hi: number, give: number) {
  const over = shown > hi ? shown - hi : shown < lo ? shown - lo : 0;
  if (!over) return shown;
  const y = Math.min(Math.abs(over), give * 0.999);
  return (over > 0 ? hi : lo) + (Math.sign(over) * (y * give)) / (BAND * (give - y));
}

const settle = (x: number, target: number, dt: number) =>
  Math.abs(x - target) < 1e-4 ? target : target + (x - target) * Math.exp(-SETTLE * dt);

export function createEarth(options: EarthOptions): Earth {
  const { canvas, reducedMotion, onFrame } = options;

  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);

  const scene = new Scene();
  const camera = new PerspectiveCamera(FOV, 1, 0.1, 100);
  const globe = new Group();
  scene.add(globe);

  const initial = options.night ? THEMES.night : THEMES.day;
  const earthUniforms = {
    dayMap: { value: null as Texture | null },
    nightMap: { value: null as Texture | null },
    night: { value: options.night ? 1 : 0 },
    lightDir: { value: LIGHT },
    rimColor: { value: initial.rim.clone() },
  };
  const haloUniforms = {
    color: { value: initial.halo.clone() },
    strength: { value: initial.haloStrength },
    limb: { value: Math.sqrt(1 - 1 / (HALO_RADIUS * HALO_RADIUS)) },
  };

  const earthGeometry = new SphereGeometry(1, 128, 64);
  const earthMaterial = new ShaderMaterial({ uniforms: earthUniforms, vertexShader, fragmentShader: earthFragment });
  globe.add(new Mesh(earthGeometry, earthMaterial));

  const haloGeometry = new SphereGeometry(HALO_RADIUS, 96, 48);
  const haloMaterial = new ShaderMaterial({
    uniforms: haloUniforms,
    vertexShader,
    fragmentShader: haloFragment,
    side: BackSide,
    transparent: true,
    depthWrite: false,
  });
  scene.add(new Mesh(haloGeometry, haloMaterial));

  const local = options.points.map((p) => new Vector3(...unitVector(p.lat, p.lon)));
  const screen: ScreenPoint[] = local.map(() => ({ x: 0, y: 0, facing: -1 }));
  const world = new Vector3();
  const toCamera = new Vector3();

  const view: View = { yaw: yawFor(HOME.lon), pitch: HOME.lat * DEG, dist: HOME.dist };
  // The speed the view moves at while nothing is holding it:
  // yaw and pitch in rad/s, zoom in e-foldings of distance per second.
  const velocity = { yaw: 0, pitch: 0, zoom: 0 };
  const pointers = new Map<number, { x: number; y: number }>();
  const keys = new Set<string>(); // arrow and zoom keys currently held down
  let pinch: { span: number; dist: number } | null = null;
  let lastMove = 0;
  let flight: Flight | null = null;
  let focused = false;
  // The globe spins slowly on its own until the visitor first turns, zooms or opens a place;
  // from then on it stays where they leave it.
  let handsOn = false;
  let spin = 0; // ramps auto-rotation up from rest
  let nightTarget = options.night ? 1 : 0;
  let nightFade = nightTarget; // linear progress of the day/night cross-fade; the shader gets it eased
  let width = 0;
  let height = 0;
  let loaded = false;
  let active = true;
  let disposed = false;
  let raf = 0;
  let last = 0;

  const textures: Texture[] = [];
  const loader = new TextureLoader();
  const load = async (url: string) => {
    const texture = await loader.loadAsync(url);
    texture.colorSpace = SRGBColorSpace;
    texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    textures.push(texture);
    return texture;
  };

  const size = options.textureSize;
  const ready = Promise.all([load(`/earth/day-${size}.webp`), load(`/earth/night-${size}.webp`)]).then(([day, nightMap]) => {
    if (disposed) return;
    earthUniforms.dayMap.value = day;
    earthUniforms.nightMap.value = nightMap;
    loaded = true;
    render();
    requestFrame();
  });

  function setTheme(t: number) {
    earthUniforms.rimColor.value.lerpVectors(THEMES.day.rim, THEMES.night.rim, t);
    haloUniforms.color.value.lerpVectors(THEMES.day.halo, THEMES.night.halo, t);
    haloUniforms.strength.value = lerp(THEMES.day.haloStrength, THEMES.night.haloStrength, t);
  }

  function project() {
    for (let i = 0; i < local.length; i++) {
      world.copy(local[i]).applyMatrix4(globe.matrixWorld);
      toCamera.copy(camera.position).sub(world).normalize();
      screen[i].facing = world.dot(toCamera);
      world.project(camera);
      screen[i].x = ((world.x + 1) / 2) * width;
      screen[i].y = ((1 - world.y) / 2) * height;
    }
    onFrame(screen);
  }

  function render() {
    if (!loaded || !width || !height) return;
    globe.rotation.set(view.pitch, view.yaw, 0);
    camera.position.set(0, 0, view.dist);
    renderer.render(scene, camera);
    project();
  }

  function requestFrame() {
    if (raf || !active || disposed) return;
    raf = requestAnimationFrame(tick);
  }

  const stop = () => {
    velocity.yaw = velocity.pitch = velocity.zoom = 0;
  };

  const held = (plus: string, minus: string) => (keys.has(plus) ? 1 : 0) - (keys.has(minus) ? 1 : 0);

  // Moves the view at its current speed. A view stretched past a limit is left alone: it is brought back below.
  function coast(dt: number) {
    view.yaw += velocity.yaw * dt;
    if (Math.abs(view.pitch) <= MAX_PITCH) view.pitch = clamp(view.pitch + velocity.pitch * dt, -MAX_PITCH, MAX_PITCH);
    if (view.dist >= MIN_DIST && view.dist <= MAX_DIST) {
      view.dist = clamp(view.dist * Math.exp(velocity.zoom * dt), MIN_DIST, MAX_DIST);
    }
  }

  function tick(now: number) {
    raf = 0;
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
    last = now;
    let moving = false;
    const touched = pointers.size > 0;

    if (flight) {
      const t = flight.duration ? Math.min(1, (now - flight.start) / flight.duration) : 1;
      const e = flight.ease(t);
      view.yaw = lerp(flight.from.yaw, flight.to.yaw, e);
      view.pitch = lerp(flight.from.pitch, flight.to.pitch, e);
      view.dist = lerp(flight.from.dist, flight.to.dist, e) + flight.lift * Math.sin(Math.PI * e);
      if (t >= 1) flight = null;
      moving = true;
    } else if (!touched && keys.size) {
      // A held key steers at a steady speed, reached within a few frames; it is not a scripted glide per press,
      // which would restart on every key repeat and leave the globe crawling.
      const k = 1 - Math.exp(-dt / KEY_RAMP);
      velocity.yaw += (KEY_TURN * held('ArrowLeft', 'ArrowRight') - velocity.yaw) * k;
      velocity.pitch += (KEY_TURN * held('ArrowUp', 'ArrowDown') - velocity.pitch) * k;
      velocity.zoom += (KEY_ZOOM * held('-', '+') - velocity.zoom) * k;
      coast(dt);
      moving = true;
    } else if (!touched && Math.hypot(velocity.yaw, velocity.pitch, velocity.zoom) > 0.01) {
      // Let go, it coasts to a stop: the same after a flick of the pointer as after a key.
      coast(dt);
      const decay = Math.exp(-COAST * dt);
      velocity.yaw *= decay;
      velocity.pitch *= decay;
      velocity.zoom *= decay;
      moving = true;
    }

    // Whatever a drag or a pinch left stretched past a limit springs back once it is let go.
    if (!flight) {
      const tilt = clamp(view.pitch, -MAX_PITCH, MAX_PITCH);
      if (!touched && view.pitch !== tilt) {
        view.pitch = settle(view.pitch, tilt, dt);
        velocity.pitch = 0;
        moving = true;
      }
      const dist = clamp(view.dist, MIN_DIST, MAX_DIST);
      if (!pinch && view.dist !== dist) {
        view.dist = settle(view.dist, dist, dt);
        velocity.zoom = 0;
        moving = true;
      }
    }

    if (!handsOn && !focused && !reducedMotion) {
      moving = true;
      if (!flight) {
        spin = Math.min(1, spin + dt / 1.5);
        view.yaw += SPIN * spin * dt;
      } else {
        spin = 0;
      }
    }

    // A change of light is not movement, so it cross-fades the same with reduced motion as without.
    if (nightFade !== nightTarget) {
      const step = dt / 0.5;
      nightFade =
        nightTarget > nightFade ? Math.min(nightTarget, nightFade + step) : Math.max(nightTarget, nightFade - step);
      earthUniforms.night.value = smooth(nightFade);
      setTheme(earthUniforms.night.value);
      moving = true;
    }

    render();
    if (moving) requestFrame();
    else last = 0;
  }

  // Flights between views ease in and out; `ease` is overridden for short moves that answer a button.
  function fly(to: View, duration?: number, ease = easeInOut) {
    const turn = wrapAngle(to.yaw - view.yaw);
    const target = {
      yaw: view.yaw + turn,
      pitch: clamp(to.pitch, -MAX_PITCH, MAX_PITCH),
      dist: clamp(to.dist, MIN_DIST, MAX_DIST),
    };
    const arc = Math.hypot(turn * Math.cos((view.pitch + target.pitch) / 2), target.pitch - view.pitch);
    flight = {
      from: { ...view },
      to: target,
      start: performance.now(),
      // Longer for a longer way round, so near and far places are reached at a similar pace.
      duration: reducedMotion ? 0 : (duration ?? 650 + 750 * Math.min(1, arc / Math.PI)),
      lift: Math.min(1.4, arc * 0.6),
      ease,
    };
    stop();
    requestFrame();
  }

  const takeOver = () => {
    handsOn = true;
    spin = 0;
  };

  // ---------- Input: drag or arrow keys to rotate, pinch, ctrl/⌘ + wheel or +/− to zoom ----------

  const span = () => {
    const [a, b] = Array.from(pointers.values());
    return Math.hypot(a.x - b.x, a.y - b.y) || 1;
  };

  // Radians per CSS pixel, so the surface under the pointer roughly follows it.
  const radiansPerPixel = () => {
    const shorter = Math.min(width, height) || 1;
    const radius = (shorter / 2) * (Math.tan(Math.asin(1 / view.dist)) / Math.tan((FOV * DEG) / 2));
    return 1 / radius;
  };

  function onPointerDown(e: PointerEvent) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // Two fingers turn and pinch; a third landing mid-gesture is ignored, so it can't make the view jump.
    if (pointers.size >= 2) return;
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) pinch = { span: span(), dist: unstretched(view.dist, MIN_DIST, MAX_DIST, DIST_GIVE) };
    // Catching the globe mid-flight or mid-coast stops it where it is.
    flight = null;
    stop();
    lastMove = e.timeStamp;
    takeOver();
    requestFrame();
  }

  // While a pointer is down the globe is the pointer: no easing, the surface stays under the finger.
  function onPointerMove(e: PointerEvent) {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    if (pinch && pointers.size === 2) {
      view.dist = stretched((pinch.dist * pinch.span) / span(), MIN_DIST, MAX_DIST, DIST_GIVE);
    } else if (pointers.size === 1) {
      const k = radiansPerPixel();
      const dt = Math.max(8, e.timeStamp - lastMove) / 1000;
      lastMove = e.timeStamp;
      view.yaw += dx * k;
      // Tilting past the limit meets growing resistance instead of a wall.
      const pull = unstretched(view.pitch, -MAX_PITCH, MAX_PITCH, PITCH_GIVE) + dy * k;
      view.pitch = stretched(pull, -MAX_PITCH, MAX_PITCH, PITCH_GIVE);
      velocity.yaw = clamp(0.5 * velocity.yaw + (0.5 * dx * k) / dt, -4, 4);
      velocity.pitch = clamp(0.5 * velocity.pitch + (0.5 * dy * k) / dt, -4, 4);
    }
    requestFrame();
  }

  function onPointerUp(e: PointerEvent) {
    if (!pointers.delete(e.pointerId)) return;
    if (pointers.size < 2) pinch = null;
    // No fling when the pointer was held still before release, when the browser took over the gesture,
    // or for visitors who asked for less motion: the globe then stays exactly where it was left.
    if (e.type === 'pointercancel' || e.timeStamp - lastMove > 90 || reducedMotion) stop();
    requestFrame();
  }

  function onWheel(e: WheelEvent) {
    if (!e.ctrlKey && !e.metaKey) return; // a plain wheel keeps scrolling the page
    e.preventDefault();
    flight = null;
    velocity.zoom = 0;
    view.dist = clamp(view.dist * Math.exp(e.deltaY * 0.01), MIN_DIST, MAX_DIST);
    takeOver();
    requestFrame();
  }

  // Arrow keys pan the view the way they do on a map (left shows what lies to the west); + and − zoom.
  // The globe moves for as long as a key is held and coasts to a stop after it; see tick().
  const STEERING = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '+', '-']);
  const keyOf = (e: KeyboardEvent) => (e.key === '=' ? '+' : e.key === '_' ? '-' : e.key);

  function onKeyDown(e: KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const key = keyOf(e);
    if (!STEERING.has(key)) return;
    e.preventDefault();
    if (keys.has(key)) return; // auto-repeat of a key already held
    keys.add(key);
    flight = null;
    takeOver();
    requestFrame();
  }

  function onKeyUp(e: KeyboardEvent) {
    if (!keys.delete(keyOf(e))) return;
    if (reducedMotion && !keys.size) stop();
    requestFrame();
  }

  // Focus moving away swallows the key-up, so let go of everything.
  function onBlur() {
    keys.clear();
  }

  function onContextLost(e: Event) {
    e.preventDefault();
    options.onContextLost();
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('keydown', onKeyDown);
  canvas.addEventListener('keyup', onKeyUp);
  canvas.addEventListener('blur', onBlur);
  canvas.addEventListener('webglcontextlost', onContextLost);

  return {
    ready,

    setSize(w, h) {
      width = w;
      height = h;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.fov = verticalFov(w, h);
      camera.updateProjectionMatrix();
      render();
    },

    setNight(night) {
      nightTarget = night ? 1 : 0;
      requestFrame();
    },

    setActive(next) {
      active = next;
      if (active) {
        requestFrame();
      } else if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
        last = 0;
      }
    },

    flyTo({ lat, lon }) {
      focused = true;
      takeOver();
      fly({ yaw: yawFor(lon), pitch: lat * DEG, dist: FOCUS_DIST });
    },

    release() {
      focused = false;
      fly({ yaw: view.yaw, pitch: view.pitch * 0.5, dist: HOME.dist }, 900);
    },

    home() {
      focused = false;
      handsOn = false;
      fly({ yaw: yawFor(HOME.lon), pitch: HOME.lat * DEG, dist: HOME.dist });
    },

    zoomBy(factor) {
      takeOver();
      // A short step that answers a button: quick off the mark, then settling.
      fly({ ...view, dist: clamp(view.dist * factor, MIN_DIST, MAX_DIST) }, 300, easeOut);
    },

    dispose() {
      disposed = true;
      if (raf) cancelAnimationFrame(raf);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('keydown', onKeyDown);
      canvas.removeEventListener('keyup', onKeyUp);
      canvas.removeEventListener('blur', onBlur);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      textures.forEach((t) => t.dispose());
      earthGeometry.dispose();
      haloGeometry.dispose();
      earthMaterial.dispose();
      haloMaterial.dispose();
      renderer.dispose();
    },
  };
}
