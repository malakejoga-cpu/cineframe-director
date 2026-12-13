/* ==========================================================================
   CineFrame Director — Pre-Built Motion Graphics Registry Blocks
   Mirrors HyperFrames `/hyperframes-registry` ergonomics so agents assemble
   tested charts, hero stats, 3D callouts, citations & transitions cleanly.
   ========================================================================== */
(function (global) {
  'use strict';

  var _blocks = {};

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function easeOutExpo(t) {
    var u = clamp(t, 0, 1);
    return u === 1 ? 1 : 1 - Math.pow(2, -10 * u);
  }

  function roundRect(ctx, x, y, w, h, r) {
    var rad = Math.max(0, Math.min(r, Math.min(w, h) * 0.5));
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }

  function registerBlock(id, renderFn) {
    _blocks[String(id)] = renderFn;
  }

  // 1. `chapter-bar` — Documentary Top Progress & Telemetry Rail
  registerBlock('chapter-bar', function (props, hud, t, stage) {
    return hud.drawChapterBar(Object.assign({ t: t, stage: stage }, props));
  });

  // 2. `hero-stat-card` — Scroll-Stopping Kinetic Impact Metric
  registerBlock('hero-stat-card', function (props, hud, t, stage) {
    var isVertical = stage && stage.height > stage.width;
    return hud.drawImpactStat(Object.assign({
      t: t,
      stage: stage,
      x: props.x !== undefined ? props.x : (isVertical ? 72 : 108),
      y: props.y !== undefined ? props.y : (isVertical ? 176 : 140),
      eyebrow: props.eyebrow || 'VERIFIED METRIC',
      value: props.stat !== undefined ? props.stat : props.value,
      headline: props.stat !== undefined ? props.stat : props.headline,
      subtitle: props.label || props.subtitle || ''
    }, props));
  });

  // 3. `tracked-3d-callout` — 3D World-Anchored Reticle + 45° Leader-Line Card
  registerBlock('tracked-3d-callout', function (props, hud, t, stage) {
    return hud.drawTrackedCallout(Object.assign({
      t: t,
      stage: stage,
      target: props.target || props.anchor,
      offsetX: props.dx !== undefined ? props.dx : props.offsetX,
      offsetY: props.dy !== undefined ? props.dy : props.offsetY,
      eyebrow: props.tag || props.eyebrow || 'TELEMETRY',
      title: props.title || 'COMPONENT',
      value: props.metric || props.value || ''
    }, props));
  });

  // 4. `telemetry-gauge` — Segmented Engineering Meter Bar
  registerBlock('telemetry-gauge', function (props, hud, t, stage) {
    return hud.drawTelemetryGauge(Object.assign({ t: t, stage: stage }, props));
  });

  // 5. `source-citation` — Vox / NYT Journalistic Credibility Pill
  registerBlock('source-citation', function (props, hud, t, stage) {
    return hud.drawCitation(Object.assign({ t: t, stage: stage }, props));
  });

  // 6. `film-grade` — Atmospheric Vignette + Viewfinder Ticks + Grain
  registerBlock('film-grade', function (props, hud, t, stage) {
    return hud.drawGradingPass(Object.assign({ t: t, stage: stage }, props));
  });

  // 7. `comparison-bars` — Multi-Row Animated Horizontal Data Chart Block
  registerBlock('comparison-bars', function (props, hud, t, stage) {
    var ctx = stage && stage.hudCtx;
    if (!ctx) return null;
    var start = props.start !== undefined ? props.start : 0;
    var end = props.end !== undefined ? props.end : stage.duration;
    if (t < start || t > end) return null;

    var enterP = easeOutExpo((t - start) / 0.5);
    var exitP = t > (end - 0.28) ? clamp((end - t) / 0.28, 0, 1) : 1;
    var alpha = clamp(enterP * exitP, 0, 1);
    if (alpha <= 0.01) return null;

    var pal = (stage.preset && stage.preset.hud) || {
      bg: 'rgba(8, 15, 28, 0.88)',
      border: '#22d3ee',
      accent: '#f59e0b',
      text: '#f8fafc',
      muted: '#94a3b8'
    };

    var W = (stage && stage.width) || 1920;
    var H = (stage && stage.height) || 1080;
    var isVert = H > W;
    var minX = isVert ? 68 : 96;
    var maxX = W - minX;
    var minY = isVert ? 164 : 88;
    var maxY = isVert ? (H - 420) : (H - 260);
    var rows = Array.isArray(props.rows) ? props.rows : [];
    var defaultW = isVert ? Math.min(690, maxX - minX) : 690;
    var defaultX = isVert ? minX : 1110;
    var x = clamp(props.x !== undefined ? props.x : defaultX, minX, Math.max(minX, maxX - 340));
    var w = clamp(props.w !== undefined ? props.w : defaultW, 320, Math.max(320, maxX - x));
    var rowH = 62;
    var h = 76 + rows.length * rowH;
    var y = clamp(props.y !== undefined ? props.y : (isVert ? 220 : 168), minY, Math.max(minY, maxY - h));

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(0, (1 - enterP) * 22);

    roundRect(ctx, x, y, w, h, 12);
    ctx.fillStyle = pal.bg;
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Header
    ctx.font = "700 12px 'JetBrains Mono', 'Consolas', monospace";
    ctx.fillStyle = pal.accent;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(String(props.eyebrow || 'EMPIRICAL FAULT DATASET').toUpperCase(), x + 22, y + 16);

    ctx.font = "800 20px 'Bahnschrift', 'Inter', 'Segoe UI', sans-serif";
    ctx.fillStyle = pal.text;
    ctx.fillText(String(props.title || 'COMPARISON').toUpperCase(), x + 22, y + 34);

    var maxVal = props.max || 100;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var ry = y + 72 + i * rowH;
      var rowDelay = start + 0.14 + i * 0.14;
      var barP = easeOutExpo((t - rowDelay) / 0.72);
      var valNum = Number(r.value) || 0;
      var shownVal = valNum * barP;
      var suffix = r.suffix !== undefined ? r.suffix : '%';
      var barColor = r.color || (i === 0 ? pal.accent : pal.border);

      ctx.font = "700 14px 'Inter', 'Segoe UI', sans-serif";
      ctx.fillStyle = pal.text;
      ctx.textAlign = 'left';
      ctx.fillText(String(r.label || '').toUpperCase(), x + 22, ry);

      ctx.font = "700 15px 'JetBrains Mono', 'Consolas', monospace";
      ctx.fillStyle = barColor;
      ctx.textAlign = 'right';
      var valStr = (valNum < 2 ? shownVal.toFixed(1) : Math.round(shownVal)) + suffix;
      ctx.fillText(valStr, x + w - 22, ry - 1);

      var trackX = x + 22;
      var trackY = ry + 22;
      var trackW = w - 44;
      var trackH = 14;
      roundRect(ctx, trackX, trackY, trackW, trackH, 5);
      ctx.fillStyle = 'rgba(148, 163, 184, 0.16)';
      ctx.fill();

      var fillW = Math.max(6, trackW * clamp((valNum / maxVal) * barP, 0.012, 1));
      roundRect(ctx, trackX, trackY, fillW, trackH, 5);
      ctx.fillStyle = barColor;
      ctx.fill();
    }

    ctx.restore();

    return hud.registerBox({
      id: props.id || 'registry-comparison-bars',
      kind: 'chart',
      x: x,
      y: y,
      w: w,
      h: h,
      text: String(props.title || 'COMPARISON')
    });
  });

  // 8. `shutter-transition` — Crisp 5-Frame Editorial Flash/Wipe Cut Polish
  registerBlock('shutter-transition', function (props, hud, t, stage) {
    var ctx = stage && stage.hudCtx;
    if (!ctx) return null;
    var W = (stage && stage.width) || 1920;
    var H = (stage && stage.height) || 1080;
    var dur = props.duration || stage.duration;
    var enterWindow = 0.16;
    var exitWindow = 0.14;

    if (props.enter !== false && t < enterWindow) {
      var p = 1 - clamp(t / enterWindow, 0, 1);
      ctx.save();
      ctx.fillStyle = 'rgba(6, 11, 20, ' + (p * 0.72).toFixed(3) + ')';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = 'rgba(34, 211, 238, ' + (p * 0.18).toFixed(3) + ')';
      ctx.fillRect(0, 0, W * p, 4);
      ctx.restore();
    }
    if (props.exit && t > dur - exitWindow) {
      var q = clamp((t - (dur - exitWindow)) / exitWindow, 0, 1);
      ctx.save();
      ctx.fillStyle = 'rgba(6, 11, 20, ' + (q * 0.65).toFixed(3) + ')';
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }
    return null;
  });

  var CineFrameRegistry = {
    register: registerBlock,
    list: function () { return Object.keys(_blocks); },
    render: function (blockId, props, stageOverride) {
      var fn = _blocks[String(blockId)];
      if (!fn) {
        console.warn('[CineFrameRegistry] Unknown block:', blockId);
        return null;
      }
      var st = stageOverride || global.__CF_STAGE;
      var t = (props && typeof props.t === 'number') ? props.t : (st ? st.currentTime : 0);
      return fn(props || {}, global.CineFrameHUD, t, st);
    }
  };

  global.CineFrameRegistry = CineFrameRegistry;
})(typeof window !== 'undefined' ? window : globalThis);
