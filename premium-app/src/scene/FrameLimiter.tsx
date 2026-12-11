// My Office: draws the office at a capped frame rate instead of on every display refresh (a ProMotion screen
// refreshes 120×/s, and the office would be drawn that often even when nothing moves). 60 frames/s normally,
// 30 in light graphics; while the window is not focused the cap halves (never below 20, or animations would
// slow down: useFrame deltas are clamped at 0.05 s). A hidden tab gets no frames at all (the browser stops rAF).
// The Canvas runs with frameloop="never" and this loop steps it, so walking, animation and the camera all
// still advance by the real time that passed.
import { useEffect } from 'react';
import { useThree } from '@react-three/fiber';
import { useOffice } from '../store/useOffice';

export function FrameLimiter() {
  const get = useThree((s) => s.get);
  useEffect(() => {
    let raf = 0;
    let last = -Infinity;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const fps = useOffice.getState().lite ? 30 : 60;
      const cap = document.hasFocus() ? fps : Math.max(20, fps / 2);
      // 10% slack, so a 60 Hz display still gets 60 frames and a 120 Hz one every second refresh.
      if (now - last < (1000 / cap) * 0.9) return;
      last = now;
      get().advance(now / 1000);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [get]);
  return null;
}
