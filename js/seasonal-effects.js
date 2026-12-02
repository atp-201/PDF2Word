/**
 * seasonal-effects.js — Hiệu ứng Tuyết tinh thể 6 cánh (Giáng Sinh) & Hoa đào rơi (Tết)
 * Tự động bật đúng mùa và tự tắt hoàn toàn khi hết lễ.
 */
(function () {
  document.addEventListener("DOMContentLoaded", () => {
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }

    const now = new Date();
    const month = now.getMonth() + 1;
    const day = now.getDate();
    const preview = new URLSearchParams(window.location.search).get("effect");
    const isMobile = window.innerWidth <= 600;

    // 1. HOA ANH ĐÀO (Tháng 1–2 hoặc ?effect=petal)
    const showPetals = preview ? preview === "petal" : (month === 1 || month === 2);
    if (showPetals) {
      const container = document.createElement("div");
      container.id = "petals-container";
      container.setAttribute("aria-hidden", "true");
      document.body.appendChild(container);

      const maxParticles = isMobile ? 10 : 22;
      const cfg = {
        interval: isMobile ? 900 : 380,
        minDuration: isMobile ? 10 : 6,
        maxDuration: isMobile ? 16 : 9,
        initialCount: isMobile ? 4 : 10
      };

      const createPetal = () => {
        if (document.hidden || container.childElementCount >= maxParticles) return;
        const petal = document.createElement("div");
        petal.className = "petal";
        const size = Math.random() * 4 + 6;
        const duration = Math.random() * (cfg.maxDuration - cfg.minDuration) + cfg.minDuration;
        petal.style.left = Math.random() * 100 + "vw";
        petal.style.width = size + "px";
        petal.style.height = size * 1.3 + "px";
        petal.style.animationDuration = duration + "s";
        petal.style.opacity = String(Math.random() * 0.3 + 0.35);
        container.appendChild(petal);
        setTimeout(() => petal.remove(), (duration + 1) * 1000);
      };

      setInterval(createPetal, cfg.interval);
      for (let i = 0; i < cfg.initialCount; i++) setTimeout(createPetal, i * 400);
      return;
    }

    // 2. TUYẾT TINH THỂ 6 CÁNH TRÊN CANVAS (01/12–26/12 hoặc ?effect=snow)
    const showSnow = preview ? preview === "snow" : (month === 12 && day <= 26);
    if (!showSnow) return;

    const canvas = document.createElement("canvas");
    canvas.id = "snow-canvas";
    canvas.setAttribute("aria-hidden", "true");
    canvas.style.cssText = "position:fixed; inset:0; width:100%; height:100%; pointer-events:none; z-index:9999;";
    document.body.appendChild(canvas);

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const createSnowSprite = (variant, isDark) => {
      const size = 64;
      const off = document.createElement("canvas");
      off.width = size;
      off.height = size;
      const c = off.getContext("2d");
      const cx = size / 2;
      const cy = size / 2;

      if (variant === 2) {
        const grad = c.createRadialGradient(cx, cy, 1, cx, cy, 20);
        if (isDark) {
          grad.addColorStop(0, "rgba(255, 255, 255, 0.95)");
          grad.addColorStop(0.5, "rgba(205, 236, 255, 0.45)");
          grad.addColorStop(1, "rgba(205, 236, 255, 0)");
        } else {
          grad.addColorStop(0, "rgba(110, 175, 225, 0.85)");
          grad.addColorStop(0.55, "rgba(165, 212, 242, 0.35)");
          grad.addColorStop(1, "rgba(165, 212, 242, 0)");
        }
        c.fillStyle = grad;
        c.beginPath();
        c.arc(cx, cy, 20, 0, Math.PI * 2);
        c.fill();
        return off;
      }

      c.translate(cx, cy);
      c.lineCap = "round";
      c.lineJoin = "round";
      c.strokeStyle = isDark ? "#eef7ff" : "#5b9fd4";
      c.shadowColor = isDark ? "rgba(180, 228, 255, 0.55)" : "rgba(55, 118, 165, 0.22)";
      c.shadowBlur = isDark ? 6 : 3;

      const armLen = variant === 0 ? 23 : 24;
      c.lineWidth = variant === 0 ? 2.1 : 1.7;

      for (let i = 0; i < 6; i++) {
        c.save();
        c.rotate((i * Math.PI) / 3);
        c.beginPath();
        c.moveTo(0, 0);
        c.lineTo(0, -armLen);
        c.stroke();

        if (variant === 0) {
          [{ y: -9, len: 6.5, angle: 0.72 }, { y: -16, len: 5.2, angle: 0.68 }].forEach((b) => {
            c.beginPath();
            c.moveTo(0, b.y);
            c.lineTo(-Math.sin(b.angle) * b.len, b.y - Math.cos(b.angle) * b.len);
            c.moveTo(0, b.y);
            c.lineTo(Math.sin(b.angle) * b.len, b.y - Math.cos(b.angle) * b.len);
            c.stroke();
          });
        } else {
          c.beginPath();
          c.moveTo(0, -14); c.lineTo(-5.5, -19.5);
          c.moveTo(0, -14); c.lineTo(5.5, -19.5);
          c.stroke();
          c.beginPath();
          c.moveTo(0, -7); c.lineTo(-3.2, -10.2); c.lineTo(0, -13.4); c.lineTo(3.2, -10.2);
          c.closePath();
          c.stroke();
        }
        c.restore();
      }
      c.fillStyle = isDark ? "#ffffff" : "#d8effc";
      c.beginPath();
      c.arc(0, 0, 2.8, 0, Math.PI * 2);
      c.fill();
      return off;
    };

    let sprites = [];
    const buildSprites = () => {
      const isDark = document.documentElement.getAttribute("data-theme") === "dark";
      sprites = [
        createSnowSprite(0, isDark),
        createSnowSprite(1, isDark),
        createSnowSprite(2, isDark)
      ];
    };
    buildSprites();

    const themeObserver = new MutationObserver(buildSprites);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    const count = isMobile ? 22 : 42;
    const flakes = [];
    const createFlake = (randomY) => {
      const depth = 0.35 + Math.random() * 0.65;
      const isSoft = depth < 0.52;
      const variant = isSoft ? 2 : (Math.random() < 0.55 ? 0 : 1);
      const size = isSoft ? (6 + depth * 10) : (11 + depth * 12);
      return {
        x: Math.random() * width,
        y: randomY ? Math.random() * height : -size - Math.random() * 60,
        depth, variant, size,
        vy: 24 + depth * 44,
        vxBase: (Math.random() - 0.5) * 14,
        swayAmp: 12 + depth * 20,
        swaySpeed: 0.7 + Math.random() * 1.1,
        phase: Math.random() * Math.PI * 2,
        rotation: Math.random() * Math.PI * 2,
        rotSpeed: (Math.random() - 0.5) * 0.85,
        opacity: isSoft ? (0.35 + depth * 0.45) : (0.5 + depth * 0.42)
      };
    };
    for (let i = 0; i < count; i++) flakes.push(createFlake(true));

    let targetWind = 0;
    let currentWind = 0;
    if (!isMobile) {
      window.addEventListener("mousemove", (e) => {
        targetWind = ((e.clientX / Math.max(width, 1)) - 0.5) * 26;
      }, { passive: true });
    }

    let rafId = null;
    let lastTime = performance.now();
    const tick = (now) => {
      const dt = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;
      currentWind += (targetWind - currentWind) * Math.min(dt * 2, 1);
      ctx.clearRect(0, 0, width, height);

      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i];
        f.phase += f.swaySpeed * dt;
        f.rotation += f.rotSpeed * dt;
        f.y += f.vy * dt;
        f.x += (f.vxBase + Math.sin(f.phase) * f.swayAmp + currentWind * f.depth) * dt;
        if (f.y > height + f.size) { flakes[i] = createFlake(false); continue; }
        if (f.x < -f.size) f.x = width + f.size;
        else if (f.x > width + f.size) f.x = -f.size;

        ctx.save();
        ctx.globalAlpha = f.opacity;
        ctx.translate(f.x, f.y);
        if (f.variant !== 2) ctx.rotate(f.rotation);
        ctx.drawImage(sprites[f.variant], -f.size / 2, -f.size / 2, f.size, f.size);
        ctx.restore();
      }
      rafId = requestAnimationFrame(tick);
    };

    const start = () => { if (rafId === null) { lastTime = performance.now(); rafId = requestAnimationFrame(tick); } };
    const stop = () => { if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; } };
    document.addEventListener("visibilitychange", () => { document.hidden ? stop() : start(); });
    window.addEventListener("resize", resize, { passive: true });
    start();
  });
})();
