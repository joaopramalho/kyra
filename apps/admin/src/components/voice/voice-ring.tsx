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

function drawRing(canvas: HTMLCanvasElement, time: number, open: number, state: VoiceRingState) {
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

  const radius = Math.min(width, height) * 0.4;
  const length = 2 * Math.PI * radius * (1 - open) + width * 0.94 * open;
  const sweep = 2 * Math.PI * (1 - open);
  const bottom = radius * (1 - open);
  const focus = radius * 7;
  const lit = state !== "off";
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
    const breath = 0.1 * Math.sin(position * Math.PI * 6 - time * 1.1);
    const taper = Math.min(1, (0.5 - Math.abs(position)) * 7);
    const wave = open * taper * (state === "live" ? speech(position, time) : 0.22 + 0.18 * Math.sin(position * 26));
    const half = radius * (0.125 * (lit ? 1 + breath : 0.8) * (1 - open * 0.75) + 0.8 * wave);
    const twist = 0.5 + (lit ? 0.14 * Math.sin(position * Math.PI * 4 - time * 0.7) : 0);
    const deep = radius * 0.07;
    const side: Point = [Math.cos(angle) * Math.sin(twist) * deep, -Math.sin(angle) * Math.sin(twist) * deep, Math.cos(twist) * deep];
    const corner = (along: number, across: number): Point => [
      x + out[0] * along * half + side[0] * across, y + out[1] * along * half + side[1] * across, side[2] * across,
    ];
    const near = [project(corner(-1, -1)), project(corner(1, -1))] as const;
    const far = [project(corner(1, 1)), project(corner(-1, 1))] as const;
    // One slow highlight circles the ring, as in the brand film.
    const light = lit ? 0.32 + 0.68 * (0.5 + 0.5 * Math.cos(angle + 0.9 - time * 0.55 + position * open * 9)) ** 1.6 : 0.2;

    blades.push({ depth: x * -Math.sin(YAW * (1 - open)), draw: () => {
    context.beginPath();
    context.moveTo(near[0][0], near[0][1]);
    for (const [cornerX, cornerY] of [near[1], ...far]) context.lineTo(cornerX, cornerY);
    context.closePath();
    // Each blade falls into shadow away from its lit edge, which keeps them apart.
    const shade = context.createLinearGradient((near[0][0] + near[1][0]) / 2, (near[0][1] + near[1][1]) / 2, (far[0][0] + far[1][0]) / 2, (far[0][1] + far[1][1]) / 2);
    shade.addColorStop(0, lit ? `rgb(${24 + 34 * light} ${40 + 62 * light} ${130 + 125 * light})` : "rgb(38 44 68)");
    shade.addColorStop(1, lit ? `rgb(${6 + 10 * light} ${10 + 20 * light} ${44 + 70 * light})` : "rgb(14 17 32)");
    context.fillStyle = shade;
    context.fill();
    context.beginPath();
    context.moveTo(near[0][0], near[0][1]);
    context.lineTo(near[1][0], near[1][1]);
    context.lineWidth = Math.max(1.1, radius * 0.016);
    context.strokeStyle = lit ? `rgb(${76 + 96 * light} ${104 + 92 * light} ${214 + 41 * light})` : "rgb(84 92 122)";
    context.stroke();
    } });
  }
  // Far blades first, so the ring has no seam where it closes.
  for (const blade of blades.sort((a, b) => b.depth - a.depth)) blade.draw();
}

/**
 * The receptionist, drawn as the blades from the brand film. The shape carries
 * the state, so callers must always say the same thing in words next to it.
 */
export function VoiceRing({ state, className, children }: { state: VoiceRingState; className?: string; children?: React.ReactNode }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const openRef = useRef(1);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const target = state === "live" ? 1 : 0;
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true;
    let visible = true;
    let frame = 0;
    let previous = 0;
    const settle = () => { openRef.current = target; drawRing(canvas, 1.2, target, state); };
    const tick = (now: number) => {
      const elapsed = Math.min(0.05, previous ? (now - previous) / 1000 : 0);
      previous = now;
      openRef.current += (target - openRef.current) * (1 - Math.exp(-elapsed * 3.2));
      if (Math.abs(target - openRef.current) < 0.0015) openRef.current = target;
      drawRing(canvas, now / 1000, openRef.current, state);
      // An unlit ring has nothing to say, so it stops once it has closed.
      frame = visible && !(state === "off" && openRef.current === target) ? requestAnimationFrame(tick) : 0;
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
      <canvas aria-hidden="true" className="absolute inset-0 size-full" ref={canvasRef} />
      {children ? <div className="absolute inset-0 flex flex-col items-center justify-center text-center">{children}</div> : null}
    </div>
  );
}
