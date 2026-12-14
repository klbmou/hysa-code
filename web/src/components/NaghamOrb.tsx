import { useEffect, useRef, useState } from 'react';

export type OrbMood = 'calm' | 'active' | 'alert' | 'happy';

interface NaghamOrbProps {
  mood?: OrbMood;
  energy?: number;
  className?: string;
  interactive?: boolean;
  onTap?: () => void;
}

type Rgb = [number, number, number];

const MOOD_PALETTES: Record<OrbMood, { a: Rgb; b: Rgb; c: Rgb }> = {
  calm: { a: [0.31, 0.27, 0.9], b: [0.55, 0.36, 0.96], c: [0.66, 0.55, 1.0] },
  active: { a: [0.13, 0.83, 0.93], b: [0.23, 0.51, 0.96], c: [0.45, 0.85, 1.0] },
  alert: { a: [0.98, 0.62, 0.16], b: [0.96, 0.32, 0.48], c: [1.0, 0.72, 0.5] },
  happy: { a: [0.93, 0.28, 0.6], b: [0.68, 0.32, 0.95], c: [1.0, 0.6, 0.9] },
};

const FALLBACK_GRADIENTS: Record<OrbMood, string> = {
  calm: 'from-indigo-600 via-purple-600 to-fuchsia-500',
  active: 'from-cyan-400 via-blue-500 to-indigo-500',
  alert: 'from-amber-400 via-orange-500 to-rose-500',
  happy: 'from-pink-500 via-fuchsia-500 to-purple-600',
};

const VERTEX_SHADER = `
attribute vec2 aPos;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `
precision highp float;

uniform vec2 uRes;
uniform float uTime;
uniform vec2 uPointer;
uniform float uTouch;
uniform float uEnergy;
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform vec3 uColorC;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 5; i++) {
    v += amp * vnoise(p);
    p = rot * p * 2.03;
    amp *= 0.5;
  }
  return v;
}

void main() {
  float minDim = min(uRes.x, uRes.y);
  vec2 p = (2.0 * gl_FragCoord.xy - uRes) / minDim;
  float t = uTime;

  float breathe = 1.0 + 0.035 * sin(t * 1.7) + 0.05 * uEnergy * sin(t * 2.9);
  float R = 0.62 * breathe;

  float ang = atan(p.y, p.x);
  float disp = (fbm(vec2(cos(ang), sin(ang)) * 2.6 + vec2(t * 0.22, -t * 0.16)) - 0.5)
             * 0.11 * (0.55 + 0.45 * uEnergy);
  float r = length(p);
  float dEdge = r - R - disp;

  float pd = length(p - uPointer);
  float ripple = sin(20.0 * pd - t * 6.5) * exp(-6.0 * pd) * uTouch * 0.6;

  float inside = 1.0 - smoothstep(-0.006, 0.006, dEdge);

  vec2 n2 = p / max(R, 0.001);
  float nz = sqrt(max(0.0, 1.0 - dot(n2, n2)));
  vec3 n = normalize(vec3(n2.x, n2.y, nz + 0.0001));
  vec3 L = normalize(vec3(-0.45, 0.65, 0.62));
  float diff = max(dot(n, L), 0.0);
  vec3 viewDir = vec3(0.0, 0.0, 1.0);
  float spec = pow(max(dot(reflect(-L, n), viewDir), 0.0), 42.0);
  float fres = pow(1.0 - nz, 2.4);

  float swirl = fbm(p * 2.8 + vec2(t * 0.28, -t * 0.2));
  vec3 base = mix(uColorA, uColorB, clamp(swirl * 1.35, 0.0, 1.0));
  vec3 col = base * (0.32 + 0.78 * diff);
  col += uColorC * fres * 1.15;
  col += vec3(1.0) * spec * 0.85;
  col += uColorC * ripple;

  float core = pow(max(0.0, 1.0 - r / max(R, 0.001)), 3.0);
  col += uColorA * core * (0.5 + 1.1 * uEnergy);

  float halo = exp(-max(0.0, dEdge) * 6.0) * (0.5 + 0.6 * uEnergy);
  vec3 haloColor = mix(uColorB, uColorC, 0.55);

  vec3 finalRgb = mix(haloColor, col, inside);
  float alpha = clamp(inside + halo * 0.85, 0.0, 1.0);
  gl_FragColor = vec4(finalRgb, alpha);
}
`;

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function lerpRgb(target: Rgb, k: number, out: Rgb): void {
  out[0] += (target[0] - out[0]) * k;
  out[1] += (target[1] - out[1]) * k;
  out[2] += (target[2] - out[2]) * k;
}

export default function NaghamOrb({
  mood = 'calm',
  energy = 0.25,
  className = '',
  interactive = true,
  onTap,
}: NaghamOrbProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [supported, setSupported] = useState(true);

  const moodRef = useRef<OrbMood>(mood);
  const energyTargetRef = useRef(Math.min(1, Math.max(0, energy)));
  const onTapRef = useRef<(() => void) | undefined>(onTap);
  const interactiveRef = useRef(interactive);

  useEffect(() => {
    moodRef.current = mood;
  }, [mood]);

  useEffect(() => {
    energyTargetRef.current = Math.min(1, Math.max(0, energy));
  }, [energy]);

  useEffect(() => {
    onTapRef.current = onTap;
    interactiveRef.current = interactive;
  }, [onTap, interactive]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const gl = canvas.getContext('webgl', {
      alpha: true,
      antialias: true,
      premultipliedAlpha: false,
      powerPreference: 'low-power',
    }) as WebGLRenderingContext | null;
    if (!gl) {
      setSupported(false);
      return;
    }

    const vertex = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fragment = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    const program = vertex && fragment ? gl.createProgram() : null;
    if (!vertex || !fragment || !program) {
      setSupported(false);
      return;
    }
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      setSupported(false);
      return;
    }
    gl.useProgram(program);

    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(program, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const uRes = gl.getUniformLocation(program, 'uRes');
    const uTime = gl.getUniformLocation(program, 'uTime');
    const uPointer = gl.getUniformLocation(program, 'uPointer');
    const uTouch = gl.getUniformLocation(program, 'uTouch');
    const uEnergy = gl.getUniformLocation(program, 'uEnergy');
    const uColorA = gl.getUniformLocation(program, 'uColorA');
    const uColorB = gl.getUniformLocation(program, 'uColorB');
    const uColorC = gl.getUniformLocation(program, 'uColorC');

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);

    const reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const timeScale = reducedMotion ? 0.2 : 1;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.round(rect.width * dpr));
      const h = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
      }
    };
    resize();

    const colors = {
      a: [...MOOD_PALETTES[moodRef.current].a] as Rgb,
      b: [...MOOD_PALETTES[moodRef.current].b] as Rgb,
      c: [...MOOD_PALETTES[moodRef.current].c] as Rgb,
    };

    const pointerCur: [number, number] = [0, 0];
    const pointerTarget: [number, number] = [0, 0];
    let touch = 0;
    let boost = 0;
    let energyCur = energyTargetRef.current;

    const toPointerSpace = (clientX: number, clientY: number): [number, number] => {
      const rect = canvas.getBoundingClientRect();
      const scaleX = canvas.width / Math.max(1, rect.width);
      const scaleY = canvas.height / Math.max(1, rect.height);
      const fx = (clientX - rect.left) * scaleX;
      const fy = (clientY - rect.top) * scaleY;
      const minDim = Math.min(canvas.width, canvas.height);
      return [(2 * fx - canvas.width) / minDim, (canvas.height - 2 * fy) / minDim];
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (!interactiveRef.current) return;
      const [x, y] = toPointerSpace(event.clientX, event.clientY);
      pointerTarget[0] = x;
      pointerTarget[1] = y;
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (!interactiveRef.current) return;
      const [x, y] = toPointerSpace(event.clientX, event.clientY);
      pointerTarget[0] = x;
      pointerTarget[1] = y;
      touch = 1;
      boost = Math.min(1, boost + 0.5);
      onTapRef.current?.();
    };
    const handlePointerLeave = () => {
      pointerTarget[0] = 0;
      pointerTarget[1] = 0;
    };
    const handleScroll = () => {
      boost = Math.min(1, boost + 0.35);
    };

    canvas.addEventListener('pointermove', handlePointerMove);
    canvas.addEventListener('pointerdown', handlePointerDown);
    canvas.addEventListener('pointerleave', handlePointerLeave);
    window.addEventListener('scroll', handleScroll, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(resize);
      resizeObserver.observe(canvas);
    }
    window.addEventListener('resize', resize);

    let raf = 0;
    let last = performance.now();
    let time = 0;

    const render = (now: number) => {
      raf = requestAnimationFrame(render);
      const dtMs = Math.min(50, now - last);
      last = now;
      if (document.hidden) return;
      const dt = dtMs / 1000;
      time += dt * timeScale;

      energyCur += (energyTargetRef.current - energyCur) * Math.min(1, dt * 3);
      boost *= Math.pow(0.05, dt);
      touch *= Math.pow(0.02, dt);
      pointerCur[0] += (pointerTarget[0] - pointerCur[0]) * Math.min(1, dt * 6);
      pointerCur[1] += (pointerTarget[1] - pointerCur[1]) * Math.min(1, dt * 6);

      const k = Math.min(1, dt * 2.5);
      const targetPalette = MOOD_PALETTES[moodRef.current];
      lerpRgb(targetPalette.a, k, colors.a);
      lerpRgb(targetPalette.b, k, colors.b);
      lerpRgb(targetPalette.c, k, colors.c);

      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(uRes, canvas.width, canvas.height);
      gl.uniform1f(uTime, time);
      gl.uniform2f(uPointer, pointerCur[0], pointerCur[1]);
      gl.uniform1f(uTouch, touch);
      gl.uniform1f(uEnergy, Math.min(1, energyCur + boost));
      gl.uniform3f(uColorA, colors.a[0], colors.a[1], colors.a[2]);
      gl.uniform3f(uColorB, colors.b[0], colors.b[1], colors.b[2]);
      gl.uniform3f(uColorC, colors.c[0], colors.c[1], colors.c[2]);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    raf = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(raf);
      canvas.removeEventListener('pointermove', handlePointerMove);
      canvas.removeEventListener('pointerdown', handlePointerDown);
      canvas.removeEventListener('pointerleave', handlePointerLeave);
      window.removeEventListener('scroll', handleScroll);
      window.removeEventListener('resize', resize);
      resizeObserver?.disconnect();
      gl.deleteBuffer(quad);
      gl.deleteProgram(program);
      gl.deleteShader(vertex);
      gl.deleteShader(fragment);
      const lose = gl.getExtension('WEBGL_lose_context');
      lose?.loseContext();
    };
  }, []);

  if (!supported) {
    return (
      <div className={`relative ${className}`} aria-hidden="true">
        <div
          className={`h-full w-full rounded-full bg-gradient-to-tr ${FALLBACK_GRADIENTS[mood]} opacity-90 blur-[1px] ${
            energy > 0.5 ? 'animate-pulse' : ''
          }`}
        />
      </div>
    );
  }

  return (
    <canvas
      ref={canvasRef}
      className={`block h-full w-full touch-none ${className}`}
      aria-hidden="true"
    />
  );
}
