"use client";

import { useEffect, useRef } from "react";

import { cn } from "@/lib/utils";

/** idle: ready and closed. live: someone is talking, so the ring opens into a wave. off: not answering. */
export type VoiceRingState = "idle" | "live" | "off";

const BLADES = 72;
const YAW = -0.3;
const PITCH = 0.12;
type Point = readonly [number, number, number];

/** What the receptionist sounds like: syllable bursts travelling along the wave. */
function speech(position: number, time: number) {
  const burst = 0.5 + 0.5 * Math.sin(time * 2.1 + position * 5);
  const syllable = Math.abs(Math.sin(position * 31 - time * 6.5) * Math.sin(position * 13 + time * 3.7));
  return (0.25 + 0.75 * burst) * syllable;
}

/** Eases 0..1 between two points of the movement, flat at both ends. */
function phase(value: number, from: number, to: number) {
  const step = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return step * step * (3 - 2 * step);
}

/** Moves toward a target from rest and arrives at rest, even when it turns back halfway. */
type Spring = { value: number; speed: number };
export function stepSpring(spring: Spring, target: number, elapsed: number, stiffness: number): Spring {
  const offset = spring.value - target;
  const decay = Math.exp(-stiffness * elapsed);
  const drive = (spring.speed + stiffness * offset) * elapsed;
  const next = { value: target + (offset + drive) * decay, speed: (spring.speed - stiffness * drive) * decay };
  return Math.abs(next.value - target) < 0.0005 && Math.abs(next.speed) < 0.002 ? { value: target, speed: 0 } : next;
}

const mix = (from: number, to: number, amount: number) => from + (to - from) * amount;

function drawRing(canvas: HTMLCanvasElement, glow: HTMLCanvasElement | null, time: number, progress: number, lit: number) {
  const context = canvas.getContext?.("2d");
  if (!context) return;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  // Hidden on small screens: there is nothing to draw and no radius to divide by.
  if (!width || !height) return;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);

  // The ring unrolls first and starts to speak as it straightens; closing runs
  // the same way back, so the voice dies down before the ring curls up.
  const open = phase(progress, 0, 0.92);
  const voice = phase(progress, 0.5, 1);
  const radius = Math.min(width, height) * 0.4;
  const sweep = 2 * Math.PI * (1 - open);
  // Never wider than the canvas while it is half open.
  const reach = Math.sin(Math.min(sweep / 2, Math.PI / 2));
  const length = Math.min(mix(2 * Math.PI * radius, width * 0.94, open), sweep > 0.01 ? (width * 0.47 * sweep) / reach : width * 0.94);
  // Kept centred, so the ends don't swing out of view.
  const bottom = sweep > 0.01 ? ((length / sweep) * (1 - Math.cos(sweep / 2))) / 2 : 0;
  const focus = radius * 7;
  const project = ([x, y, z]: Point) => {
    const turnedX = x * Math.cos(YAW * (1 - open)) + z * Math.sin(YAW * (1 - open) - 0.45 * open);
    const depth = z * Math.cos(YAW) - x * Math.sin(YAW * (1 - open));
    const turnedY = y * Math.cos(PITCH) - depth * Math.sin(PITCH);
    const scale = focus / (focus + depth);
    return [width / 2 + turnedX * scale, height / 2 + turnedY * scale] as const;
  };

  const blades: Array<{ depth: number; draw: () => void }> = [];
  for (let index = 0; index < BLADES; index += 1) {
    const position = index / BLADES - 0.5;
    const angle = position * sweep;
    const [x, y] = sweep > 0.01
      ? [(length / sweep) * Math.sin(angle), bottom - (length / sweep) * (1 - Math.cos(angle))]
      : [position * length, bottom];
    const out: Point = [Math.sin(angle), Math.cos(angle), 0];
    const breath = 0.1 * lit * Math.sin(position * Math.PI * 6 - time * 1.1);
    const taper = Math.min(1, (0.5 - Math.abs(position)) * 7);
    const wave = voice * taper * speech(position, time);
    const half = radius * (0.125 * (mix(0.8, 1, lit) + breath) * (1 - open * 0.75) + 0.8 * wave);
    const twist = 0.5 + 0.14 * lit * Math.sin(position * Math.PI * 4 - time * 0.7);
    const deep = radius * 0.07;
    const side: Point = [Math.cos(angle) * Math.sin(twist) * deep, -Math.sin(angle) * Math.sin(twist) * deep, Math.cos(twist) * deep];
    const corner = (along: number, across: number): Point => [
      x + out[0] * along * half + side[0] * across, y + out[1] * along * half + side[1] * across, side[2] * across,
    ];
    const near = [project(corner(-1, -1)), project(corner(1, -1))] as const;
    const far = [project(corner(1, 1)), project(corner(-1, 1))] as const;
    // One slow highlight circles the ring, as in the brand film.
    const light = 0.32 + 0.68 * (0.5 + 0.5 * Math.cos(angle + 0.9 - time * 0.55 + position * open * 9)) ** 1.6;
    const paint = (off: readonly number[], base: readonly number[], gain: readonly number[]) =>
      `rgb(${off.map((channel, slot) => Math.round(mix(channel, base[slot]! + gain[slot]! * light, lit))).join(" ")})`;

    blades.push({ depth: x * -Math.sin(YAW * (1 - open)), draw: () => {
    context.beginPath();
    context.moveTo(near[0][0], near[0][1]);
    for (const [cornerX, cornerY] of [near[1], ...far]) context.lineTo(cornerX, cornerY);
    context.closePath();
    // Each blade falls into shadow away from its lit edge, which keeps them apart.
    const shade = context.createLinearGradient((near[0][0] + near[1][0]) / 2, (near[0][1] + near[1][1]) / 2, (far[0][0] + far[1][0]) / 2, (far[0][1] + far[1][1]) / 2);
    shade.addColorStop(0, paint([38, 44, 68], [26, 44, 142], [38, 66, 113]));
    shade.addColorStop(1, paint([14, 17, 32], [6, 10, 44], [10, 20, 70]));
    context.fillStyle = shade;
    context.fill();
    context.beginPath();
    context.moveTo(near[0][0], near[0][1]);
    context.lineTo(near[1][0], near[1][1]);
    context.lineWidth = Math.max(1.1, radius * 0.016);
    context.strokeStyle = paint([84, 92, 122], [80, 110, 222], [102, 100, 33]);
    context.stroke();
    } });
  }
  // Far blades first, so the ring has no seam where it closes.
  for (const blade of blades.sort((a, b) => b.depth - a.depth)) blade.draw();

  // The light the blades throw, as in the film: a small copy, blurred by CSS.
  const halo = glow?.getContext?.("2d");
  if (!glow || !halo) return;
  const small = [Math.max(1, Math.round(width / 3)), Math.max(1, Math.round(height / 3))] as const;
  if (glow.width !== small[0] || glow.height !== small[1]) [glow.width, glow.height] = small;
  halo.clearRect(0, 0, ...small);
  halo.globalAlpha = lit;
  halo.drawImage(canvas, 0, 0, ...small);
}

/**
 * The receptionist, drawn as the blades from the brand film. The shape carries
 * the state, so callers must always say the same thing in words next to it.
 */
export function VoiceRing({ state, className, children }: { state: VoiceRingState; className?: string; children?: React.ReactNode }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const glowRef = useRef<HTMLCanvasElement>(null);
  const openRef = useRef<Spring>({ value: 1, speed: 0 });
  const litRef = useRef<Spring>({ value: state === "off" ? 0 : 1, speed: 0 });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const target = state === "live" ? 1 : 0;
    const lit = state === "off" ? 0 : 1;
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true;
    let visible = true;
    let frame = 0;
    let previous = 0;
    const settle = () => {
      openRef.current = { value: target, speed: 0 };
      litRef.current = { value: lit, speed: 0 };
      drawRing(canvas, glowRef.current, 1.2, target, lit);
    };
    const tick = (now: number) => {
      const elapsed = Math.min(0.05, previous ? (now - previous) / 1000 : 0);
      previous = now;
      openRef.current = stepSpring(openRef.current, target, elapsed, 2.7);
      litRef.current = stepSpring(litRef.current, lit, elapsed, 5);
      drawRing(canvas, glowRef.current, now / 1000, openRef.current.value, litRef.current.value);
      // An unlit ring has nothing to say, so it stops once it has closed.
      const resting = state === "off" && openRef.current.value === target && litRef.current.value === lit;
      frame = visible && !resting ? requestAnimationFrame(tick) : 0;
    };
    const start = () => { previous = 0; if (!frame && visible) frame = requestAnimationFrame(tick); };
    if (still) settle(); else start();

    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => { if (still) settle(); else start(); });
    resize?.observe(canvas);
    const sight = still || typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(([entry]) => { visible = entry?.isIntersecting ?? true; start(); });
    sight?.observe(canvas);
    return () => { cancelAnimationFrame(frame); resize?.disconnect(); sight?.disconnect(); };
  }, [state]);

  return (
    <div className={cn("relative", className)} data-voice-state={state}>
      <canvas aria-hidden="true" className="absolute inset-0 size-full scale-[1.03] opacity-90 blur-[18px]" ref={glowRef} />
      <canvas aria-hidden="true" className="absolute inset-0 size-full" ref={canvasRef} />
      {children ? (
        // The centre clears before the ring opens and returns once it has closed.
        <div
          className={cn("absolute inset-0 flex flex-col items-center justify-center text-center transition-opacity motion-reduce:transition-none", state === "live" ? "opacity-0 duration-200" : "opacity-100 delay-1000 duration-500")}
          inert={state === "live"}
        >{children}</div>
      ) : null}
    </div>
  );
}
