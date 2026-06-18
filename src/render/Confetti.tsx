import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";

// Deterministic pseudo-random in [0,1) from an integer seed (stable across frames,
// so the render is reproducible — no Math.random at render time).
const rnd = (seed: number) => {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

const COLORS = ["#ff5a5f", "#ffd166", "#06d6a0", "#4d96ff", "#f78fb3", "#fff"];

// A confetti/balloon-burst that explodes outward from centre on the drop, then
// flutters down with gravity. ~90 pieces over ~1.3s.
export const Confetti: React.FC<{ pieces?: number }> = ({ pieces = 90 }) => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const cx = width / 2, cy = height * 0.45;
  return (
    <AbsoluteFill style={{ pointerEvents: "none" }}>
      {Array.from({ length: pieces }, (_, i) => {
        const ang = rnd(i) * Math.PI * 2;
        const speed = 14 + rnd(i + 99) * 26;
        const vx = Math.cos(ang) * speed;
        const vy = Math.sin(ang) * speed - 10;          // bias upward on burst
        const g = 0.9;
        const x = cx + vx * frame;
        const y = cy + vy * frame + 0.5 * g * frame * frame;
        const size = 10 + rnd(i + 7) * 18;
        const rot = (rnd(i + 3) * 360) + frame * (4 + rnd(i + 5) * 8);
        const life = 40 + rnd(i + 11) * 25;
        const opacity = Math.max(0, 1 - frame / life);
        if (opacity <= 0) return null;
        return (
          <div key={i} style={{
            position: "absolute", left: x, top: y, width: size, height: size * 0.6,
            background: COLORS[i % COLORS.length], opacity,
            transform: `rotate(${rot}deg)`, borderRadius: 2,
          }} />
        );
      })}
    </AbsoluteFill>
  );
};
