"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { cx } from "@/ui/cx";

const SHADES = " .:-=+*#%@";
const N = 128;
const NEIGHBOURS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

/** The logo's depth at a point: a thin badge, or her head (crown, muzzle). */
function depth(x: number, y: number, head: boolean) {
  const crown = Math.sqrt(
    Math.max(0.025, 1 - (x / 0.91) ** 2 - ((y - 0.13) / 0.87) ** 2),
  );
  const muzzle = Math.exp(-((x / 0.32) ** 2 + ((y - 0.38) / 0.22) ** 2));
  return head ? 0.1 + 0.68 * crown + 0.18 * muzzle : 0.085 + 0.035 * crown;
}

/** `[x, y, z, nx, ny, nz, ink]` over her face, the back, and the rim between. */
function sculpt(pixels: Uint8ClampedArray, head: boolean): number[][] {
  const points: number[][] = [];
  const solid = (i: number, j: number) =>
    i >= 0 && j >= 0 && i < N && j < N && pixels[(j * N + i) * 4 + 3] > 100;
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      if (!solid(i, j)) continue;
      const [x, y, k] = [(i - 63.5) / 64, (j - 63.5) / 64, (j * N + i) * 4];
      const z = depth(x, y, head);
      const back = head ? -0.83 * (z - 0.04) : -0.09;
      const ink =
        (pixels[k] * 0.3 + pixels[k + 1] * 0.59 + pixels[k + 2] * 0.11) / 255;
      const nx = (z - depth(x + 0.016, y, head)) / 0.016;
      const ny = (z - depth(x, y + 0.016, head)) / 0.016;
      points.push(
        [x, y, z, nx, ny, 1, ink],
        [x, y, back, nx * 0.8, ny * 0.8, -1, 0.72],
      );
      for (const [dx, dy] of NEIGHBOURS)
        if (!solid(i + dx, j + dy))
          for (let d = back; d < z; d += 0.015)
            points.push([x, y, d, dx, dy, 0, 0.68]);
    }
  return points;
}

/**
 * The logo as a turning ASCII badge in the text colour: drag to turn it, tap
 * her for a "Nya~", tap beside her to swap the badge for her sculpted head. It
 * turns on its own unless motion is reduced.
 */
export function AsciiCat({ className }: { className?: string }) {
  const t = useTranslations("setup.asciiCat");
  const ref = useRef<HTMLCanvasElement>(null);
  const [words, setWords] = useState<
    readonly { id: number; x: number; y: number }[]
  >([]);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const still = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    let models: number[][][] = [];
    let head = 0;
    let [yaw, pitch, cell, frame, last] = [-0.5, 0, 1, 0, 0];
    let spans: { first: number; last: number }[] = [];
    let drag: { x: number; y: number; tap: boolean } | null = null;

    const draw = () => {
      // On a light page the ink is dark, so the dense glyphs draw her dark
      // lines rather than her pale fur: shade by darkness there.
      const root = document.documentElement.classList;
      const onLight = !(
        root.contains("dark") ||
        (!root.contains("light") &&
          window.matchMedia?.("(prefers-color-scheme: dark)").matches)
      );
      const { width, height } = canvas.getBoundingClientRect();
      const size = Math.min(width, height);
      cell = Math.max(4, size / 105) * 0.59;
      const [cols, rows] = [
        Math.ceil(width / cell),
        Math.ceil(height / (cell * 1.55)),
      ];
      const depths = new Float32Array(cols * rows).fill(-Infinity);
      const shades = new Uint8Array(cols * rows);
      const [cy, sy, cp, sp] = [
        Math.cos(yaw),
        Math.sin(yaw),
        Math.cos(pitch),
        Math.sin(pitch),
      ];
      for (const [x, y, z, nx, ny, nz, ink] of models[head] ?? []) {
        const [rx, rz] = [x * cy + z * sy, z * cy - x * sy];
        const zz = rz * cp - y * sp;
        const scale = (size * 1.56) / (4 - zz);
        const col = Math.floor((width / 2 + rx * scale) / cell);
        const line = Math.floor(
          (height / 2 + (y * cp + rz * sp) * scale) / (cell * 1.55),
        );
        const at = line * cols + col;
        if (
          col < 0 ||
          col >= cols ||
          line < 0 ||
          line >= rows ||
          zz <= depths[at]
        )
          continue;
        depths[at] = zz;
        const light =
          (-(nx * cy + nz * sy) * 0.55 -
            ny * 0.4 +
            (nz * cy - nx * sy) * 0.55) /
          Math.hypot(nx, ny, nz);
        const tone = onLight
          ? 0.9 * (1 - ink) ** 1.5 + 0.12 * (1 - light)
          : ink < 0.13
            ? 0
            : 0.23 + 0.53 * ink + 0.24 * light;
        shades[at] = tone && Math.max(1, Math.min(9, Math.round(tone * 9)));
      }
      ctx.clearRect(0, 0, width, height);
      ctx.font = `bold ${cell / 0.602}px ui-monospace, monospace`;
      ctx.fillStyle = getComputedStyle(canvas).color;
      ctx.textBaseline = "middle";
      spans = [];
      for (let j = 0; j < rows; j++) {
        let text = "";
        for (let i = 0; i < cols; i++) {
          text += SHADES[shades[j * cols + i]];
          if (depths[j * cols + i] > -Infinity)
            spans[j] = { first: spans[j]?.first ?? i, last: i };
        }
        ctx.fillText(text, 0, (j + 0.5) * cell * 1.55);
      }
    };
    const loop = (now: number) => {
      frame = requestAnimationFrame(loop);
      if (now - last < 40) return;
      if (!drag && !still) yaw += Math.min(0.08, (now - last) / 1000) * 0.35;
      last = now;
      draw();
    };
    const logo = new Image();
    logo.onload = () => {
      const c = Object.assign(document.createElement("canvas"), {
        width: N,
        height: N,
      }).getContext("2d");
      c?.drawImage(logo, 0, 0, N, N);
      const pixels = c?.getImageData(0, 0, N, N).data;
      models = pixels ? [sculpt(pixels, false), sculpt(pixels, true)] : [];
      frame = requestAnimationFrame(loop);
    };
    logo.src = "/logo.png";
    const resize = new ResizeObserver(() => {
      const { width, height } = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      [canvas.width, canvas.height] = [
        Math.round(width * dpr),
        Math.round(height * dpr),
      ];
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw();
    });
    resize.observe(canvas);
    canvas.onpointerdown = (event) => {
      canvas.setPointerCapture(event.pointerId);
      drag = { x: event.clientX, y: event.clientY, tap: true };
    };
    canvas.onpointermove = (event) => {
      const [dx, dy] = [
        event.clientX - (drag?.x ?? 0),
        event.clientY - (drag?.y ?? 0),
      ];
      if (!drag || (drag.tap && Math.hypot(dx, dy) < 5)) return;
      yaw += dx * 0.012;
      pitch = Math.max(-1.4, Math.min(1.4, pitch + dy * 0.012));
      drag = { x: event.clientX, y: event.clientY, tap: false };
      draw();
    };
    canvas.onpointerup = (event) => {
      const box = canvas.getBoundingClientRect();
      const [x, y] = [event.clientX - box.left, event.clientY - box.top];
      const span = spans[Math.floor(y / (cell * 1.55))];
      const col = Math.floor(x / cell);
      if (drag?.tap && span && col >= span.first && col <= span.last)
        setWords((shown) => [
          ...shown.slice(-4),
          { id: event.timeStamp, x, y },
        ]);
      else if (drag?.tap) {
        head = 1 - head;
        draw();
      }
      drag = null;
    };
    return () => {
      logo.onload = null;
      resize.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <div className={cx("relative", className)}>
      <canvas
        ref={ref}
        aria-hidden
        className="size-full cursor-grab touch-none text-ui-ink active:cursor-grabbing"
      />
      {words.map(({ id, x, y }) => (
        <span
          key={id}
          aria-hidden
          style={
            {
              left: x,
              top: y,
              "--ui-drift-x": "24px",
              "--ui-drift-y": "26px",
            } as React.CSSProperties
          }
          className="pointer-events-none absolute animate-ui-float-away text-sm font-extrabold text-ui-accent-ink motion-reduce:animate-ui-fade-out"
          onAnimationEnd={() =>
            setWords((shown) => shown.filter((word) => word.id !== id))
          }
        >
          {t("meow")}
        </span>
      ))}
    </div>
  );
}
