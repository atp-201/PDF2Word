/**
 * seasonal-effects.js — Hiệu ứng Giáng Sinh (Tuyết 6 cánh + Ông già Noel & tuần lộc mini)
 * và Tết Nguyên Đán (Hoa mai & hoa đào 5 cánh + Múa lân mini & Ông Địa).
 * Tự động bật đúng mùa và tự tắt hoàn toàn khi hết lễ.
 * Xem thử nhanh: ?holiday=noel | ?holiday=tet | ?holiday=none (hoặc ?effect=snow | ?effect=petal)
 */
(function () {
  const TET_DATES = {
    2026: "2026-02-17",
    2027: "2027-02-06",
    2028: "2028-01-26",
    2029: "2029-02-13",
    2030: "2030-02-03",
    2031: "2031-01-23",
    2032: "2032-02-11"
  };

  function detectSeason() {
    const params = new URLSearchParams(window.location.search);
    const h = (params.get("holiday") || params.get("effect") || "").toLowerCase();
    if (h === "none") return null;
    if (h === "noel" || h === "snow") return "noel";
    if (h === "tet" || h === "petal") return "tet";

    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth() + 1;
    const day = now.getDate();

    // Tết Nguyên Đán: từ 23 tháng Chạp (-7 ngày) đến hết Mùng 10 (+9 ngày)
    const tetIso = TET_DATES[year];
    if (tetIso) {
      const [y, mo, da] = tetIso.split("-").map(Number);
      const today = new Date(year, now.getMonth(), day);
      const tetDay = new Date(y, mo - 1, da);
      const diff = Math.round((today - tetDay) / 86400000);
      if (diff >= -7 && diff <= 9) return "tet";
    }

    // Giáng Sinh: 01/12 – 31/12
    if (month === 12 && day >= 1 && day <= 31) return "noel";
    return null;
  }

  function injectParadeStyles(topDesktop, topMobile) {
    if (document.getElementById("rcd-seasonal-style")) return;
    const style = document.createElement("style");
    style.id = "rcd-seasonal-style";
    style.textContent = `
      .rcd-parade-track{position:fixed;top:${topDesktop}px;left:0;width:100%;height:96px;pointer-events:none;z-index:9998;overflow:hidden}
      .rcd-santa-runner,.rcd-lion-runner{position:absolute;top:6px;left:-190px;opacity:0;will-change:transform}
      .rcd-santa-runner{width:136px;filter:drop-shadow(0 4px 8px rgba(19,45,28,.22))}
      .rcd-lion-runner{width:134px;filter:drop-shadow(0 4px 8px rgba(130,35,10,.22))}
      .rcd-santa-runner img,.rcd-lion-runner img{width:100%;height:auto;display:block;user-select:none}
      .rcd-santa-runner.flying{animation:rcdSubSantaGlide 12.5s linear forwards}
      .rcd-lion-runner.running{animation:rcdSubLionParade 13.5s linear forwards}
      .rcd-santa-bob{animation:rcdSubSantaBob 1.4s ease-in-out infinite}
      .rcd-lion-hop{animation:rcdSubLionHop .72s ease-in-out infinite}
      @keyframes rcdSubSantaGlide{0%{transform:translateX(0);opacity:0}4%{opacity:1}94%{opacity:1}100%{transform:translateX(calc(100vw + 240px));opacity:0}}
      @keyframes rcdSubSantaBob{0%,100%{transform:translateY(0) rotate(-1.2deg)}50%{transform:translateY(-5px) rotate(1.3deg)}}
      @keyframes rcdSubLionParade{0%{transform:translateX(0);opacity:0}4%{opacity:1}94%{opacity:1}100%{transform:translateX(calc(100vw + 240px));opacity:0}}
      @keyframes rcdSubLionHop{0%,100%{transform:translateY(0) rotate(-1.4deg)}45%{transform:translateY(-6px) rotate(1.7deg)}70%{transform:translateY(-1px) rotate(-.4deg)}}
      .rcd-parade-dot{position:absolute;width:4.5px;height:4.5px;border-radius:50%;pointer-events:none;animation:rcdSubDotFade .92s ease-out forwards}
      @keyframes rcdSubDotFade{0%{opacity:.95;transform:scale(1) translate(0,0)}100%{opacity:0;transform:scale(.2) translate(-14px,6px)}}
      @media (max-width:600px){
        .rcd-parade-track{top:${topMobile}px;height:78px}
        .rcd-santa-runner{width:106px;left:-150px}
        .rcd-lion-runner{width:104px;left:-150px}
      }
    `;
    document.head.appendChild(style);
  }

  function initParade(mode, isMobile) {
    injectParadeStyles(56, 48);
    const isNoel = mode === "noel";
    const trackId = isNoel ? "noelSantaTrack" : "tetLionTrack";
    if (document.getElementById(trackId)) return;

    const track = document.createElement("div");
    track.id = trackId;
    track.className = "rcd-parade-track";
    track.setAttribute("aria-hidden", "true");
    track.innerHTML = isNoel
      ? `<div class="rcd-santa-runner" id="rcdParadeRunner"><div class="rcd-santa-bob"><img src="assets/santa-sleigh.webp" alt="" width="640" height="268" decoding="async" draggable="false"></div></div>`
      : `<div class="rcd-lion-runner" id="rcdParadeRunner"><div class="rcd-lion-hop"><img src="assets/tet-lion-dance.webp" alt="" width="640" height="346" decoding="async" draggable="false"></div></div>`;
    document.body.appendChild(track);

    const runner = document.getElementById("rcdParadeRunner");
    if (!runner) return;

    const activeCls = isNoel ? "flying" : "running";
    let dotTimer = null;
    let nextTimer = null;

    const stopDots = () => {
      if (dotTimer) {
        clearInterval(dotTimer);
        dotTimer = null;
      }
    };

    const launch = () => {
      if (document.hidden) {
        nextTimer = setTimeout(launch, 6000);
        return;
      }
      runner.classList.remove(activeCls);
      void runner.offsetWidth;
      runner.classList.add(activeCls);

      stopDots();
      dotTimer = setInterval(() => {
        if (document.hidden) return;
        const rect = runner.getBoundingClientRect();
        const trackRect = track.getBoundingClientRect();
        if (rect.left > window.innerWidth + 40) { stopDots(); return; }
        if (rect.right < 0) return;
        const dot = document.createElement("span");
        dot.className = "rcd-parade-dot";
        dot.style.background = isNoel
          ? "radial-gradient(circle, #fff8d6 0%, #f5b942 60%, transparent 100%)"
          : (Math.random() < 0.6
              ? "radial-gradient(circle, #fff3b0, #f5b942)"
              : "radial-gradient(circle, #ff8a80, #e53935)");
        dot.style.left = Math.max(0, rect.left + 8) + "px";
        dot.style.top = (rect.top - trackRect.top + rect.height * 0.58 + (Math.random() - 0.5) * 14) + "px";
        track.appendChild(dot);
        setTimeout(() => dot.remove(), 940);
      }, isMobile ? 220 : 165);
    };

    runner.addEventListener("animationend", () => {
      stopDots();
      runner.classList.remove(activeCls);
      clearTimeout(nextTimer);
      nextTimer = setTimeout(launch, 22000);
    });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) stopDots();
    });

    nextTimer = setTimeout(launch, 2000);
  }

  function initCanvas(mode, isMobile) {
    const canvas = document.createElement("canvas");
    canvas.id = mode === "noel" ? "snow-canvas" : "holiday-canvas";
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

    const makeOffscreen = (drawFn) => {
      const size = 64;
      const off = document.createElement("canvas");
      off.width = size;
      off.height = size;
      const c = off.getContext("2d");
      drawFn(c, size / 2, size / 2);
      return off;
    };

    const createSnowSprite = (variant, isDark) => makeOffscreen((c, cx, cy) => {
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
        return;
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
    });

    const createFlowerSprite = (isMai) => makeOffscreen((c, cx, cy) => {
      c.translate(cx, cy);
      c.shadowColor = "rgba(0, 0, 0, 0.14)";
      c.shadowBlur = 3;

      for (let i = 0; i < 5; i++) {
        c.save();
        c.rotate((i * Math.PI * 2) / 5);
        const grad = c.createRadialGradient(0, -4, 1, 0, -13, 16);
        if (isMai) {
          grad.addColorStop(0, "#d97706");
          grad.addColorStop(0.28, "#facc15");
          grad.addColorStop(0.85, "#fde047");
          grad.addColorStop(1, "#fef08a");
        } else {
          grad.addColorStop(0, "#be185d");
          grad.addColorStop(0.25, "#f472b6");
          grad.addColorStop(0.75, "#fbcfe8");
          grad.addColorStop(1, "#fff1f2");
        }
        c.fillStyle = grad;
        c.beginPath();
        c.moveTo(0, -2);
        c.bezierCurveTo(9, -6, 11, -20, 3, -24);
        c.quadraticCurveTo(0, -21, -3, -24);
        c.bezierCurveTo(-11, -20, -9, -6, 0, -2);
        c.fill();
        c.restore();
      }

      c.shadowBlur = 0;
      c.strokeStyle = isMai ? "#b45309" : "#f59e0b";
      c.lineWidth = 1.1;
      for (let i = 0; i < 10; i++) {
        const a = (i * Math.PI * 2) / 10;
        const r = i % 2 === 0 ? 8.5 : 6.2;
        c.beginPath();
        c.moveTo(0, 0);
        c.lineTo(Math.cos(a) * r, Math.sin(a) * r);
        c.stroke();
        c.fillStyle = isMai ? "#fef08a" : "#fde047";
        c.beginPath();
        c.arc(Math.cos(a) * r, Math.sin(a) * r, 1.4, 0, Math.PI * 2);
        c.fill();
      }
      c.fillStyle = isMai ? "#92400e" : "#9d174d";
      c.beginPath();
      c.arc(0, 0, 2.3, 0, Math.PI * 2);
      c.fill();
    });

    let sprites = [];
    const buildSprites = () => {
      if (mode === "noel") {
        const isDark = document.documentElement.getAttribute("data-theme") === "dark";
        sprites = [
          createSnowSprite(0, isDark),
          createSnowSprite(1, isDark),
          createSnowSprite(2, isDark)
        ];
      } else {
        sprites = [
          createFlowerSprite(true),
          createFlowerSprite(false)
        ];
      }
    };
    buildSprites();

    if (mode === "noel") {
      const themeObserver = new MutationObserver(buildSprites);
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    }

    const count = mode === "noel" ? (isMobile ? 22 : 42) : (isMobile ? 16 : 28);
    const items = [];
    const createItem = (randomY) => {
      const depth = 0.35 + Math.random() * 0.65;
      if (mode === "noel") {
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
          opacity: isSoft ? (0.35 + depth * 0.45) : (0.5 + depth * 0.42),
          noRotate: variant === 2
        };
      }
      const size = 15 + depth * 13;
      return {
        x: Math.random() * width,
        y: randomY ? Math.random() * height : -size - Math.random() * 60,
        depth,
        variant: Math.random() < 0.5 ? 0 : 1,
        size,
        vy: 20 + depth * 32,
        vxBase: (Math.random() - 0.5) * 12,
        swayAmp: 16 + depth * 22,
        swaySpeed: 0.6 + Math.random() * 0.9,
        phase: Math.random() * Math.PI * 2,
        rotation: Math.random() * Math.PI * 2,
        rotSpeed: (Math.random() - 0.5) * 1.1,
        opacity: 0.72 + depth * 0.25,
        noRotate: false
      };
    };
    for (let i = 0; i < count; i++) items.push(createItem(true));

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

      for (let i = 0; i < items.length; i++) {
        const f = items[i];
        f.phase += f.swaySpeed * dt;
        f.rotation += f.rotSpeed * dt;
        f.y += f.vy * dt;
        f.x += (f.vxBase + Math.sin(f.phase) * f.swayAmp + currentWind * f.depth) * dt;
        if (f.y > height + f.size) { items[i] = createItem(false); continue; }
        if (f.x < -f.size) f.x = width + f.size;
        else if (f.x > width + f.size) f.x = -f.size;

        ctx.save();
        ctx.globalAlpha = f.opacity;
        ctx.translate(f.x, f.y);
        if (!f.noRotate) ctx.rotate(f.rotation);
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
  }

  document.addEventListener("DOMContentLoaded", () => {
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const season = detectSeason();
    if (!season) return;
    const isMobile = window.innerWidth <= 600;
    initCanvas(season, isMobile);
    initParade(season, isMobile);
  });
})();
