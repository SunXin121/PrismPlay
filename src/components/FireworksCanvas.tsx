import React, { useEffect, useRef } from 'react';

interface Rocket {
  x: number;
  y: number;
  speed: number;
  targetY: number;
  hue: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  ttl: number;
  hue: number;
}

function isFestiveWindow(now = new Date()): boolean {
  const m = now.getMonth() + 1;
  const d = now.getDate();
  // New Year's Day (Jan 1-3) or Lunar New Year / Lantern Festival typical window (Jan 24 - Mar 3)
  return (m === 1 && (d <= 3 || d >= 24)) || m === 2 || (m === 3 && d <= 3);
}

interface FireworksCanvasProps {
  mode: 'auto' | 'on' | 'off' | string;
}

/** MoonTVPlus festive fireworks ambient particle canvas (T2.5). */
export const FireworksCanvas: React.FC<FireworksCanvasProps> = ({ mode }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const active = mode === 'on' || (mode === 'auto' && isFestiveWindow());

  useEffect(() => {
    if (!active) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = 0;
    let height = 0;
    const setSize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    setSize();
    window.addEventListener('resize', setSize);

    const rockets: Rocket[] = [];
    const particles: Particle[] = [];
    let lastLaunch = 0;
    let rafId = 0;

    const launch = () => {
      rockets.push({
        x: Math.random() * width,
        y: height + 20,
        speed: 3 + Math.random() * 1.8,
        targetY: height * (0.2 + Math.random() * 0.45),
        hue: Math.random() * 360,
      });
    };

    const explode = (r: Rocket) => {
      const count = 34 + Math.floor(Math.random() * 18);
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count + Math.random() * 0.2;
        const speed = 1 + Math.random() * 1.9;
        particles.push({
          x: r.x,
          y: r.targetY,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          life: 0,
          ttl: 56 + Math.random() * 28,
          hue: r.hue,
        });
      }
    };

    const animate = (time: number) => {
      if (!document.hidden) {
        ctx.clearRect(0, 0, width, height);
        if (time - lastLaunch > 850 + Math.random() * 650) {
          if (rockets.length < 4) launch();
          lastLaunch = time;
        }
        for (let i = rockets.length - 1; i >= 0; i--) {
          const r = rockets[i];
          const prevY = r.y;
          r.y -= r.speed;
          ctx.strokeStyle = `hsla(${r.hue}, 100%, 70%, 0.75)`;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(r.x, prevY + 5);
          ctx.lineTo(r.x, r.y);
          ctx.stroke();
          if (r.y <= r.targetY) {
            rockets.splice(i, 1);
            explode(r);
          }
        }
        for (let i = particles.length - 1; i >= 0; i--) {
          const p = particles[i];
          p.life += 1;
          p.x += p.vx;
          p.y += p.vy;
          p.vy += 0.03;
          const alpha = Math.max(0, 1 - p.life / p.ttl) * 0.85;
          ctx.fillStyle = `hsla(${p.hue}, 100%, 66%, ${alpha})`;
          ctx.beginPath();
          ctx.arc(p.x, p.y, 2, 0, Math.PI * 2);
          ctx.fill();
          if (p.life >= p.ttl) particles.splice(i, 1);
        }
      }
      rafId = window.requestAnimationFrame(animate);
    };

    rafId = window.requestAnimationFrame(animate);
    return () => {
      window.removeEventListener('resize', setSize);
      window.cancelAnimationFrame(rafId);
    };
  }, [active]);

  if (!active) return null;

  return (
    <canvas
      ref={canvasRef}
      className="fixed inset-0 z-30 pointer-events-none"
      aria-hidden="true"
    />
  );
};
