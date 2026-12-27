(function () {
  const canvas = document.getElementById('c');
  const ctx = canvas.getContext('2d');

  // Keskin kenarlar icin DPR olcekleme (Watch3'te 1, iPhone/masaustunde 2)
  const SIZE = 360;
  const DPR = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = SIZE * DPR;
  canvas.height = SIZE * DPR;
  ctx.scale(DPR, DPR);

  const CX = SIZE / 2;
  const CY = SIZE / 2;
  const IDLE_SLEEPY_MS = 65000;
  const IDLE_SLEEP_MS = 110000;

  // Saf 2 renk paletleri
  const PALETTES = [
    { name: 'Plum',   sclera: '#7D6BF2', pupil: '#652146' },
    { name: 'Laser',  sclera: '#FFFFFF', pupil: '#FF0800' },
    { name: 'Mono',   sclera: '#FFFFFF', pupil: '#0A0A0A' },
    { name: 'Cyan',   sclera: '#6BEBFF', pupil: '#0A3B5C' },
    { name: 'Mint',   sclera: '#69F0AE', pupil: '#0E472D' },
    { name: 'Amber',  sclera: '#FFCA4B', pupil: '#5E2705' }
  ];
  let palIdx = 0;

  // Stabil, yag gibi akan yay fizigi
  class Spring {
    constructor(val, k, d) {
      this.val = val;
      this.target = val;
      this.vel = 0;
      this.k = k || 120;
      this.d = d || 22;
    }
    step(dt) {
      const steps = 2;
      const h = dt / steps;
      for (let i = 0; i < steps; i++) {
        const accel = (this.target - this.val) * this.k - this.vel * this.d;
        this.vel += accel * h;
        this.val += this.vel * h;
      }
      return this.val;
    }
    impulse(v) {
      this.vel += v;
    }
  }

  // Kritik sonumlu yumusak kafa donusu + daha seri bebek bakisi
  const sp = {
    yaw: new Spring(0, 36, 12.0),
    pitch: new Spring(0, 36, 12.0),
    roll: new Spring(0, 30, 11.0),
    gazeX: new Spring(0, 72, 17.0),
    gazeY: new Spring(0, 72, 17.0),

    scaleX: new Spring(1, 180, 16),
    scaleY: new Spring(1, 180, 16),
    sizeL: new Spring(1, 140, 18),
    sizeR: new Spring(1, 140, 18),
    pupilRx: new Spring(0.082, 160, 18),
    pupilRy: new Spring(0.265, 160, 18),
    cross: new Spring(0.072, 120, 18),

    topLidL: new Spring(0, 210, 24),
    topLidR: new Spring(0, 210, 24),
    botLidL: new Spring(0, 210, 24),
    botLidR: new Spring(0, 210, 24),
    lidSlope: new Spring(0, 150, 20),
    bounceP: new Spring(0, 190, 14),
    shakeY: new Spring(0, 340, 15)
  };

  let rawAimX = 0;
  let rawAimY = 0;
  let smoothAimX = 0;
  let smoothAimY = 0;

  let mood = 'idle';
  let moodTimer = 0;
  let manualHold = false;
  let lastInputTime = performance.now();
  let lastPointerTime = 0;
  let brightness = 1.0;

  let nextSaccade = 1.3;
  let nextBlink = 2.4;
  let blinkState = 0;
  let blinkTimer = 0;
  let blinkL = 0;
  let blinkR = 0;
  let doubleBlink = false;

  let pokeTimes = [];
  let lastTapTime = 0;
  let lastAccel = { x: 0, y: 0, z: 0 };
  let shakeEnergy = 0;
  let motionStarted = false;
  let wakeLock = null;

  // --- Yumusatilmis 3D Kure Projeksiyonu ---
  const SPHERE_R = 175;
  const CAM_D = 6.0;
  const Z_SIL = 1 / CAM_D;
  const R_SIL_3D = Math.sqrt(1 - Z_SIL * Z_SIL);
  const PROJ_SCALE = SPHERE_R * R_SIL_3D;

  let cYaw = 1, sYaw = 0, cPit = 1, sPit = 0, cRol = 1, sRol = 0;

  function updateHeadMatrix(yaw, pitch, roll) {
    cYaw = Math.cos(yaw); sYaw = Math.sin(yaw);
    cPit = Math.cos(pitch); sPit = Math.sin(pitch);
    cRol = Math.cos(roll); sRol = Math.sin(roll);
  }

  function projectPoint(ut, vt, eyeAz, eyeEl) {
    const d = Math.hypot(ut, vt);
    let x0 = 0, y0 = 0, z0 = 1;
    if (d > 1e-6) {
      const sd = Math.sin(d) / d;
      x0 = ut * sd;
      y0 = vt * sd;
      z0 = Math.cos(d);
    }

    const ce = Math.cos(eyeEl), se = Math.sin(eyeEl);
    const x1 = x0;
    const y1 = y0 * ce - z0 * se;
    const z1 = y0 * se + z0 * ce;

    const ca = Math.cos(eyeAz), sa = Math.sin(eyeAz);
    const x2 = x1 * ca + z1 * sa;
    const y2 = y1;
    const z2 = -x1 * sa + z1 * ca;

    const x3 = x2 * cRol - y2 * sRol;
    const y3 = x2 * sRol + y2 * cRol;
    const z3 = z2;

    const x4 = x3;
    const y4 = y3 * cPit + z3 * sPit;
    const z4 = -y3 * sPit + z3 * cPit;

    let x = x4 * cYaw + z4 * sYaw;
    let y = y4;
    let z = -x4 * sYaw + z4 * cYaw;

    if (z < Z_SIL) {
      const rxy = Math.hypot(x, y) || 1e-6;
      x = (x / rxy) * R_SIL_3D;
      y = (y / rxy) * R_SIL_3D;
      z = Z_SIL;
    }

    const k = (CAM_D / (CAM_D - z)) * PROJ_SCALE;
    return [CX + x * k, CY + y * k];
  }

  function tracePoly(pts) {
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      if (i === 0) ctx.moveTo(pts[i][0], pts[i][1]);
      else ctx.lineTo(pts[i][0], pts[i][1]);
    }
    ctx.closePath();
  }

  // Sifir glitch goz kapagi kesisimi
  function computeApertureUV(rx, ry, tilt, topLid, botLid, lidSlope, side) {
    const c = Math.cos(tilt);
    const s = Math.sin(tilt);
    const invRx2 = 1 / (rx * rx);
    const invRy2 = 1 / (ry * ry);
    const A = s * s * invRx2 + c * c * invRy2;
    const Bcoef = 2 * c * s * (invRx2 - invRy2);
    const Ccoef = c * c * invRx2 + s * s * invRy2;

    const utMax = Math.sqrt(rx * rx * c * c + ry * ry * s * s);
    const vtMax = Math.sqrt(rx * rx * s * s + ry * ry * c * c);

    function ellipseY(ut) {
      const B = Bcoef * ut;
      const C = Ccoef * ut * ut - 1;
      const disc = B * B - 4 * A * C;
      if (disc <= 0) {
        const y = -B / (2 * A);
        return [y, y];
      }
      const sq = Math.sqrt(disc);
      return [(-B - sq) / (2 * A), (-B + sq) / (2 * A)];
    }

    const hasTop = topLid > 0.004 || Math.abs(lidSlope) > 0.01;
    const hasBot = botLid > 0.004;
    const slopeAmp = lidSlope * side * vtMax * 0.56;
    const topBase = -vtMax * 1.03 + topLid * (vtMax * 2.10);
    const botBase = vtMax * 1.03 - botLid * (vtMax * 1.66);

    function visBounds(ut) {
      const bounds = ellipseY(ut);
      let vt = bounds[0];
      let vb = bounds[1];
      const f = ut / utMax;

      if (hasTop) {
        const curve = (1 - f * f) * vtMax * 0.07 * Math.min(1, topLid * 2);
        const tl = topBase + f * slopeAmp + curve;
        if (tl > vt) vt = tl;
      }
      if (hasBot) {
        const curve = -(1 - f * f) * vtMax * 0.34 * botLid;
        const bl = botBase + curve;
        if (bl < vb) vb = bl;
      }
      return [vt, vb];
    }

    if (!hasTop && !hasBot) {
      const N = 56;
      const pts = new Array(N);
      for (let i = 0; i < N; i++) {
        const a = (i / N) * Math.PI * 2;
        const lu = Math.cos(a) * rx;
        const lv = Math.sin(a) * ry;
        pts[i] = [lu * c - lv * s, lu * s + lv * c];
      }
      return pts;
    }

    const M = 96;
    const us = new Array(M + 1);
    let firstI = -1, lastI = -1;
    for (let i = 0; i <= M; i++) {
      const u = -utMax * Math.cos((i * Math.PI) / M);
      us[i] = u;
      const b = visBounds(u);
      if (b[1] - b[0] > 1e-5) {
        if (firstI === -1) firstI = i;
        lastI = i;
      }
    }

    if (firstI === -1 || lastI <= firstI) return null;

    let uL = us[firstI];
    if (firstI > 0) {
      let lo = us[firstI - 1], hi = us[firstI];
      for (let k = 0; k < 8; k++) {
        const mid = 0.5 * (lo + hi);
        const b = visBounds(mid);
        if (b[1] - b[0] > 1e-5) hi = mid; else lo = mid;
      }
      uL = hi;
    }

    let uR = us[lastI];
    if (lastI < M) {
      let lo = us[lastI], hi = us[lastI + 1];
      for (let k = 0; k < 8; k++) {
        const mid = 0.5 * (lo + hi);
        const b = visBounds(mid);
        if (b[1] - b[0] > 1e-5) lo = mid; else hi = mid;
      }
      uR = lo;
    }

    if (uR - uL < 1e-4) return null;

    const K = 36;
    const pts = [];
    for (let i = 0; i <= K; i++) {
      const f = 0.5 * (1 - Math.cos((i * Math.PI) / K));
      const u = uL + (uR - uL) * f;
      pts.push([u, visBounds(u)[0]]);
    }
    for (let i = K - 1; i > 0; i--) {
      const f = 0.5 * (1 - Math.cos((i * Math.PI) / K));
      const u = uL + (uR - uL) * f;
      pts.push([u, visBounds(u)[1]]);
    }
    return pts;
  }

  function setMood(m, duration, hold) {
    mood = m;
    moodTimer = duration || 0;
    manualHold = Boolean(hold);

    if (m === 'shock') {
      sp.scaleX.impulse(-1.2);
      sp.scaleY.impulse(1.8);
      sp.bounceP.impulse(-0.55);
    } else if (m === 'happy' || m === 'wink') {
      sp.bounceP.impulse(-0.4);
      sp.scaleX.impulse(1.0);
      sp.scaleY.impulse(-0.8);
    } else if (m === 'annoyed') {
      sp.shakeY.impulse(1.8);
      sp.scaleY.impulse(-0.9);
    } else if (m === 'big' || m === 'curious') {
      sp.bounceP.impulse(-0.22);
      sp.roll.target = (Math.random() > 0.5 ? 1 : -1) * 0.12;
    } else if (m === 'dizzy') {
      sp.shakeY.impulse(2.2);
    }
  }

  function triggerBlink(isDouble) {
    if (mood === 'sleep' || mood === 'happy' || mood === 'wink') return;
    blinkState = 1;
    blinkTimer = 0;
    doubleBlink = Boolean(isDouble);
    sp.scaleX.impulse(0.35);
  }

  // --- Tam Ekran + Wake Lock (Watch3 Samsung Internet & iPhone / Desktop) ---
  function isFullscreen() {
    return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  }

  function enterFullscreen() {
    const el = document.documentElement;
    try {
      if (el.requestFullscreen) {
        const p = el.requestFullscreen();
        if (p && p.catch) p.catch(function () {});
      } else if (el.webkitRequestFullscreen) {
        el.webkitRequestFullscreen();
      }
    } catch (_) {}
  }

  function toggleFullscreen() {
    try {
      if (isFullscreen()) {
        if (document.exitFullscreen) document.exitFullscreen();
        else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      } else {
        enterFullscreen();
      }
    } catch (_) {}
  }

  function syncFsClass() {
    if (isFullscreen()) document.body.classList.add('is-fs');
    else document.body.classList.remove('is-fs');
  }
  document.addEventListener('fullscreenchange', syncFsClass);
  document.addEventListener('webkitfullscreenchange', syncFsClass);

  function requestWakeLock() {
    try {
      if (navigator.wakeLock && navigator.wakeLock.request && !wakeLock) {
        navigator.wakeLock.request('screen').then(function (lock) {
          wakeLock = lock;
          wakeLock.addEventListener('release', function () { wakeLock = null; });
        }).catch(function () {});
      }
    } catch (_) {}
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') {
      requestWakeLock();
    }
  });

  // --- Ivmeolcer (Watch3 + iPhone Safari izinli) ---
  function handleMotion(e) {
    const a = e.accelerationIncludingGravity;
    if (!a) return;
    const ax = a.x || 0;
    const ay = a.y || 0;
    const az = a.z || 0;

    const delta =
      Math.abs(ax - lastAccel.x) +
      Math.abs(ay - lastAccel.y) +
      Math.abs(az - lastAccel.z);
    lastAccel = { x: ax, y: ay, z: az };

    if (delta > 1.4) {
      lastInputTime = performance.now();
      if (mood === 'sleep' || mood === 'sleepy') {
        setMood(delta > 6 ? 'annoyed' : 'idle', delta > 6 ? 2.2 : 0, false);
      }
    }

    if (delta > 10) shakeEnergy = Math.min(100, shakeEnergy + delta * 1.6);
    if (shakeEnergy > 48 && mood !== 'dizzy') {
      setMood('dizzy', 3.0, false);
      shakeEnergy = 0;
    } else if (delta > 15 && mood !== 'dizzy' && mood !== 'shock') {
      setMood('shock', 1.6, false);
    }

    if (mood !== 'sleep' && mood !== 'dizzy' && (performance.now() - lastPointerTime > 1200)) {
      rawAimX = Math.tanh(ax * -0.18);
      rawAimY = Math.tanh(ay * 0.18);
    }
  }

  function startMotionIfNeeded() {
    if (motionStarted) return;
    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
      // iPhone Safari: kullanici dokunusu ile izin ister
      DeviceMotionEvent.requestPermission().then(function (state) {
        if (state === 'granted') {
          motionStarted = true;
          window.addEventListener('devicemotion', handleMotion);
        }
      }).catch(function () {});
    } else {
      motionStarted = true;
      window.addEventListener('devicemotion', handleMotion);
    }
  }

  // Watch3 / Android / Desktop direkt dinlemeye baslar
  if (typeof DeviceMotionEvent === 'undefined' || typeof DeviceMotionEvent.requestPermission !== 'function') {
    motionStarted = true;
    window.addEventListener('devicemotion', handleMotion);
  }

  // --- Tizen Isik Sensoru ---
  try {
    if (typeof tizen !== 'undefined' && tizen.sensorservice) {
      const lightSensor = tizen.sensorservice.getDefaultSensor('LIGHT');
      lightSensor.setChangeListener(function (data) {
        const lux = data.lightLevel || 0;
        brightness = lux < 12 ? 0.55 : (lux > 250 ? 1.0 : 0.88);
      }, 500);
      lightSensor.start();
    }
  } catch (_) {
    brightness = 1.0;
  }

  // --- Fare & Dokunmatik Surukleme Takibi ---
  function updateAimFromClient(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = (clientX - cx) / (rect.width * 0.72);
    const dy = (clientY - cy) / (rect.height * 0.72);

    rawAimX = Math.tanh(dx * 1.05);
    rawAimY = Math.tanh(dy * 0.95);
    lastPointerTime = performance.now();
    lastInputTime = lastPointerTime;

    if (mood === 'sleepy' && !manualHold) {
      setMood('curious', 1.5, false);
    }
  }

  window.addEventListener('pointermove', function (e) {
    updateAimFromClient(e.clientX, e.clientY);
  });

  // Eski Tizen tarayici icin dokunmatik yedek
  canvas.addEventListener('touchmove', function (e) {
    if (e.touches && e.touches.length > 0) {
      updateAimFromClient(e.touches[0].clientX, e.touches[0].clientY);
    }
  }, { passive: true });

  // Ekrana tiklama: tepki + iPhone sensor izni + WakeLock + Watch3'te ilk tikta tam ekran
  canvas.addEventListener('click', function () {
    const now = performance.now();
    lastInputTime = now;
    manualHold = false;

    startMotionIfNeeded();
    requestWakeLock();

    // Watch3 gibi kucuk ekranda ilk dokunusta adres cubugunu gizlemek icin tam ekran dene
    const isWatch = window.innerWidth <= 420 && window.innerHeight <= 420;
    if (isWatch && !isFullscreen()) {
      enterFullscreen();
    }

    // Cift tik: tam ekran ac/kapa
    if (now - lastTapTime < 310) {
      lastTapTime = 0;
      toggleFullscreen();
      return;
    }
    lastTapTime = now;

    if (mood === 'sleep') {
      setMood('annoyed', 2.2, false);
      return;
    }

    pokeTimes.push(now);
    pokeTimes = pokeTimes.filter(function (t) { return now - t < 1500; });
    if (pokeTimes.length >= 4) {
      pokeTimes = [];
      setMood('annoyed', 2.3, false);
      return;
    }

    const r = Math.random();
    if (r < 0.30) setMood('happy', 1.6, false);
    else if (r < 0.55) setMood('shock', 1.5, false);
    else if (r < 0.78) setMood('big', 1.8, false);
    else setMood('wink', 1.3, false);
  });

  // Onizleme butonlari
  const controls = document.getElementById('controls');
  const colorBtn = document.getElementById('colorBtn');
  if (controls) {
    controls.addEventListener('click', function (e) {
      const btn = e.target.closest ? e.target.closest('button') : e.target;
      if (!btn || btn.tagName !== 'BUTTON') return;
      startMotionIfNeeded();
      requestWakeLock();

      if (btn.id === 'colorBtn') {
        palIdx = (palIdx + 1) % PALETTES.length;
        colorBtn.textContent = 'Renk: ' + PALETTES[palIdx].name;
        sp.scaleX.impulse(0.75);
        sp.scaleY.impulse(0.75);
        return;
      }
      if (btn.id === 'fsBtn') {
        toggleFullscreen();
        return;
      }
      const m = btn.getAttribute('data-mood');
      if (m) {
        lastInputTime = performance.now();
        setMood(m, 0, m !== 'idle');
      }
    });
  }

  function drawSphereArc(eyeAz, eyeEl, rx, isHappy, color) {
    const steps = 28;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = isHappy ? 9 : 3.8;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const f = (i / steps) * 2 - 1;
      const u = f * rx * 0.84;
      const v = isHappy
        ? (f * f - 0.55) * 0.22
        : (0.45 - f * f) * 0.12 + 0.08;
      const pt = projectPoint(u, v, eyeAz, eyeEl);
      if (i === 0) ctx.moveTo(pt[0], pt[1]);
      else ctx.lineTo(pt[0], pt[1]);
    }
    ctx.stroke();
    ctx.restore();
  }

  function drawEye(opts) {
    const side = opts.isLeft ? 1 : -1;

    if (opts.isSleep && opts.topLid > 0.92) {
      drawSphereArc(opts.eyeAz, opts.eyeEl, opts.rx, false, opts.pal.sclera);
      return;
    }

    if (opts.isHappy && opts.botLid > 0.72) {
      drawSphereArc(opts.eyeAz, opts.eyeEl, opts.rx, true, opts.pal.sclera);
      return;
    }

    const apertureUV = computeApertureUV(
      opts.rx, opts.ry, opts.eyeTilt,
      opts.topLid, opts.botLid, opts.lidSlope, side
    );
    if (!apertureUV || apertureUV.length < 3) return;

    const aperturePts = new Array(apertureUV.length);
    for (let i = 0; i < apertureUV.length; i++) {
      aperturePts[i] = projectPoint(apertureUV[i][0], apertureUV[i][1], opts.eyeAz, opts.eyeEl);
    }

    ctx.save();
    tracePoly(aperturePts);
    ctx.fillStyle = opts.pal.sclera;
    ctx.fill();
    ctx.clip();

    let pu = opts.pOffU;
    let pv = opts.pOffV;
    if (opts.dizzyT > 0) {
      const ang = opts.t * 8.5 * side;
      pu = Math.cos(ang) * (opts.rx * 0.34);
      pv = Math.sin(ang) * (opts.ry * 0.34);
    }

    const maxU = Math.max(0.03, opts.rx - opts.pRx * 0.72);
    const maxV = Math.max(0.03, opts.ry - opts.pRy * 0.72);
    pu = Math.max(-maxU, Math.min(maxU, pu));
    pv = Math.max(-maxV, Math.min(maxV, pv));

    const PN = 40;
    const pupilPts = new Array(PN);
    const effPRx = Math.max(0.020, opts.pRx);
    const effPRy = Math.max(0.020, opts.pRy);
    const cp = Math.cos(opts.pupilTilt);
    const sp_ = Math.sin(opts.pupilTilt);

    for (let i = 0; i < PN; i++) {
      const a = (i / PN) * Math.PI * 2;
      const lu = Math.cos(a) * effPRx;
      const lv = Math.sin(a) * effPRy;
      const ru = lu * cp - lv * sp_;
      const rv = lu * sp_ + lv * cp;
      pupilPts[i] = projectPoint(pu + ru, pv + rv, opts.eyeAz, opts.eyeEl);
    }

    tracePoly(pupilPts);
    ctx.fillStyle = opts.pal.pupil;
    ctx.fill();

    ctx.restore();
  }

  let lastT = performance.now();

  function frame(now) {
    const dt = Math.min(0.05, (now - lastT) / 1000);
    lastT = now;
    const t = now / 1000;

    shakeEnergy = Math.max(0, shakeEnergy - dt * 28);

    if (moodTimer > 0) {
      moodTimer -= dt;
      if (moodTimer <= 0 && !manualHold) {
        setMood('idle', 0, false);
      }
    }

    if (!manualHold) {
      const idleFor = now - lastInputTime;
      if (idleFor > IDLE_SLEEP_MS && mood !== 'sleep') {
        setMood('sleep', 0, false);
      } else if (idleFor > IDLE_SLEEPY_MS && idleFor <= IDLE_SLEEP_MS && mood === 'idle') {
        setMood('sleepy', 0, false);
      }
    }

    const pointerIdle = now - lastPointerTime > 2200;
    if (pointerIdle && (mood === 'idle' || mood === 'big' || mood === 'curious' || mood === 'sleepy')) {
      nextSaccade -= dt;
      if (nextSaccade <= 0) {
        if (Math.random() < 0.34) {
          rawAimX = (Math.random() - 0.5) * 0.22;
          rawAimY = (Math.random() - 0.5) * 0.18;
        } else {
          rawAimX = (Math.random() - 0.5) * 1.65;
          rawAimY = (Math.random() - 0.5) * 1.1;
        }
        if (mood === 'idle' && !manualHold && Math.random() < 0.16) {
          const r = Math.random();
          if (r < 0.45) setMood('big', 1.7, false);
          else if (r < 0.78) setMood('curious', 1.8, false);
          else setMood('shock', 1.1, false);
        }
        nextSaccade = 1.2 + Math.random() * 2.5;
      }
    }

    nextBlink -= dt;
    if (nextBlink <= 0 && blinkState === 0) {
      triggerBlink(Math.random() < 0.24);
      nextBlink = mood === 'sleepy' ? (1.3 + Math.random() * 1.5) : (2.2 + Math.random() * 3.6);
    }

    if (blinkState === 1) {
      blinkTimer += dt;
      const p = Math.min(1, blinkTimer / 0.055);
      blinkL = p;
      blinkR = Math.max(0, Math.min(1, (blinkTimer - 0.012) / 0.055));
      if (blinkR >= 1) {
        blinkState = 2;
        blinkTimer = 0;
      }
    } else if (blinkState === 2) {
      blinkTimer += dt;
      const p = 1 - Math.min(1, blinkTimer / 0.11);
      blinkL = p;
      blinkR = 1 - Math.max(0, Math.min(1, (blinkTimer - 0.012) / 0.11));
      if (p <= 0 && blinkR <= 0) {
        blinkState = 0;
        blinkL = 0;
        blinkR = 0;
        sp.scaleY.impulse(0.45);
        if (doubleBlink) {
          doubleBlink = false;
          setTimeout(function () { triggerBlink(false); }, 110);
        }
      }
    }

    const expAlpha = 1 - Math.exp(-9.5 * dt);
    smoothAimX += (rawAimX - smoothAimX) * expAlpha;
    smoothAimY += (rawAimY - smoothAimY) * expAlpha;

    let tTopL = 0, tTopR = 0, tBotL = 0, tBotR = 0, tSlope = 0;
    let tSzL = 1, tSzR = 1, tScX = 1, tScY = 1;
    let tPRx = 0.082, tPRy = 0.265, tCross = 0.072;

    if (mood === 'sleep') {
      sp.yaw.target = 0;
      sp.pitch.target = 0.04;
      sp.roll.target = 0;
      sp.gazeX.target = 0;
      sp.gazeY.target = 0;
    } else if (mood === 'dizzy') {
      sp.yaw.target = Math.sin(t * 3.8) * 0.26;
      sp.pitch.target = Math.cos(t * 3.8) * 0.18;
      sp.roll.target = Math.sin(t * 4.5) * 0.14;
      sp.gazeX.target = 0;
      sp.gazeY.target = 0;
    } else {
      sp.yaw.target = smoothAimX * 0.39;
      sp.pitch.target = smoothAimY * 0.28;
      if (mood !== 'curious') {
        sp.roll.target = smoothAimX * 0.07;
      }
      sp.gazeX.target = smoothAimX * 0.125;
      sp.gazeY.target = smoothAimY * 0.105;
    }

    switch (mood) {
      case 'idle':
        break;
      case 'big':
        tPRx = 0.170; tPRy = 0.285; tCross = 0.048;
        tScX = 1.03; tScY = 1.03;
        break;
      case 'shock':
        tPRx = 0.025; tPRy = 0.025; tCross = 0.088;
        tScX = 0.96; tScY = 1.07;
        break;
      case 'curious':
        tSzL = 1.10; tSzR = 0.90;
        tPRx = 0.135; tPRy = 0.265; tCross = 0.045;
        break;
      case 'happy':
        tBotL = 0.86; tBotR = 0.86;
        tScX = 1.04; tScY = 0.95;
        break;
      case 'wink':
        tTopR = 0.98;
        tSzL = 1.05;
        tPRx = 0.13; tPRy = 0.27;
        break;
      case 'annoyed':
        tTopL = 0.42; tTopR = 0.42;
        tBotL = 0.12; tBotR = 0.12;
        tSlope = 0.88;
        tPRx = 0.070; tPRy = 0.21; tCross = 0.075;
        break;
      case 'dizzy':
        tSzL = 1.09; tSzR = 0.89;
        tPRx = 0.082; tPRy = 0.082; tCross = 0;
        break;
      case 'sleepy':
        tTopL = 0.52 + Math.sin(t * 1.4) * 0.06;
        tTopR = 0.52 + Math.sin(t * 1.4) * 0.06;
        tSlope = -0.24;
        tPRx = 0.098; tPRy = 0.22;
        break;
      case 'sleep':
        tTopL = 1.0; tTopR = 1.0;
        break;
    }

    sp.topLidL.target = Math.max(tTopL, blinkL);
    sp.topLidR.target = Math.max(tTopR, blinkR);
    sp.botLidL.target = tBotL;
    sp.botLidR.target = tBotR;
    sp.lidSlope.target = tSlope;
    sp.sizeL.target = tSzL;
    sp.sizeR.target = tSzR;
    sp.scaleX.target = tScX;
    sp.scaleY.target = tScY;
    sp.pupilRx.target = tPRx;
    sp.pupilRy.target = tPRy;
    sp.cross.target = tCross;
    sp.bounceP.target = 0;
    sp.shakeY.target = 0;

    for (const k in sp) sp[k].step(dt);

    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, SIZE, SIZE);

    const pal = PALETTES[palIdx];
    const breathPitch = Math.sin(t * (mood === 'sleep' ? 1.5 : 2.3)) * 0.016;
    const breathScale = 1 + Math.sin(t * 2.3 + 0.4) * 0.010;

    updateHeadMatrix(
      sp.yaw.val + sp.shakeY.val,
      sp.pitch.val + breathPitch + sp.bounceP.val,
      sp.roll.val
    );

    ctx.save();
    ctx.globalAlpha = mood === 'sleep' ? 0.75 : brightness;

    const eyeAz = 0.382;
    const eyeEl = 0.01;
    const baseRx = 0.340 * sp.scaleX.val * breathScale;
    const baseRy = 0.388 * sp.scaleY.val * breathScale;
    const eyeTilt = -0.34;
    const pupilTilt = 0.08;
    const dizzyT = mood === 'dizzy' ? 1 : 0;

    drawEye({
      eyeAz: -eyeAz,
      eyeEl: eyeEl,
      eyeTilt: eyeTilt,
      pupilTilt: pupilTilt,
      isLeft: true,
      rx: baseRx * sp.sizeL.val,
      ry: baseRy * sp.sizeL.val,
      pOffU: sp.gazeX.val + sp.cross.val,
      pOffV: sp.gazeY.val,
      pRx: sp.pupilRx.val * sp.sizeL.val,
      pRy: sp.pupilRy.val * sp.sizeL.val,
      topLid: sp.topLidL.val,
      botLid: sp.botLidL.val,
      lidSlope: sp.lidSlope.val,
      pal: pal,
      isSleep: mood === 'sleep',
      isHappy: mood === 'happy',
      dizzyT: dizzyT,
      t: t
    });

    drawEye({
      eyeAz: eyeAz,
      eyeEl: eyeEl,
      eyeTilt: -eyeTilt,
      pupilTilt: -pupilTilt,
      isLeft: false,
      rx: baseRx * sp.sizeR.val,
      ry: baseRy * sp.sizeR.val,
      pOffU: sp.gazeX.val - sp.cross.val,
      pOffV: sp.gazeY.val,
      pRx: sp.pupilRx.val * sp.sizeR.val,
      pRy: sp.pupilRy.val * sp.sizeR.val,
      topLid: sp.topLidR.val,
      botLid: sp.botLidR.val,
      lidSlope: sp.lidSlope.val,
      pal: pal,
      isSleep: mood === 'sleep',
      isHappy: mood === 'happy',
      dizzyT: dizzyT,
      t: t
    });

    ctx.restore();

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
})();
