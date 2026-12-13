/* ==========================================================================
   CineFrame Director — 2D Canvas Motion Graphics & Typography Compositor
   Resolution: 1920x1080 | Deterministic Seekable HUD | Quantitative Box Audit
   ========================================================================== */
(function (global) {
  'use strict';

  var WIDTH = 1920;
  var HEIGHT = 1080;
  var SAFE = {
    minX: 72,
    minY: 56,
    maxX: 1848,
    maxY: 1024,
    calloutMinX: 96,
    calloutMaxX: 1824,
    calloutMinY: 88,
    calloutMaxY: 820,
    captionFloorY: 835,
    captionCenterY: 915
  };

  function syncStageMetrics(stage) {
    var w = (stage && stage.width) ? stage.width : ((_activeState.stage && _activeState.stage.width) || 1920);
    var h = (stage && stage.height) ? stage.height : ((_activeState.stage && _activeState.stage.height) || 1080);
    WIDTH = w;
    HEIGHT = h;
    if (h > w) {
      // 9:16 Vertical Shorts / Reels Safe Geometry (e.g. 1080x1920)
      SAFE.minX = 54;
      SAFE.maxX = w - 54;
      SAFE.minY = 110;
      SAFE.maxY = h - 180;
      SAFE.calloutMinX = 68;
      SAFE.calloutMaxX = w - 68;
      SAFE.calloutMinY = 164;
      SAFE.calloutMaxY = h - 420;
      SAFE.captionFloorY = h - 390;
      SAFE.captionCenterY = h - 290;
    } else {
      // 16:9 Landscape Broadcast Safe Geometry (e.g. 1920x1080)
      SAFE.minX = 72;
      SAFE.maxX = w - 72;
      SAFE.minY = 56;
      SAFE.maxY = h - 56;
      SAFE.calloutMinX = 96;
      SAFE.calloutMaxX = w - 96;
      SAFE.calloutMinY = 88;
      SAFE.calloutMaxY = h - 260;
      SAFE.captionFloorY = h - 245;
      SAFE.captionCenterY = h - 165;
    }
    if (CineFrameHUD) {
      CineFrameHUD.WIDTH = WIDTH;
      CineFrameHUD.HEIGHT = HEIGHT;
    }
    return SAFE;
  }

  var DEFAULT_PALETTE = {
    bg: 'rgba(8, 15, 28, 0.84)',
    border: '#22d3ee',
    accent: '#f59e0b',
    danger: '#ef4444',
    text: '#f8fafc',
    muted: '#94a3b8'
  };

  var FONT_DISPLAY = "'Bahnschrift', 'Inter', 'Segoe UI', system-ui, sans-serif";
  var FONT_SANS = "'Inter', 'Segoe UI', system-ui, -apple-system, sans-serif";
  var FONT_MONO = "'JetBrains Mono', 'Cascadia Mono', 'Consolas', ui-monospace, monospace";

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function smoothstep(e0, e1, x) {
    var t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function easeOutCubic(t) {
    var u = 1 - clamp(t, 0, 1);
    return 1 - u * u * u;
  }

  function easeOutBack(t, overshoot) {
    var s = overshoot !== undefined ? overshoot : 1.35;
    var u = clamp(t, 0, 1) - 1;
    return 1 + u * u * ((s + 1) * u + s);
  }

  function easeInCubic(t) {
    var u = clamp(t, 0, 1);
    return u * u * u;
  }

  function localMulberry32(seed) {
    if (global.CineFrame && typeof global.CineFrame.mulberry32 === 'function') {
      return global.CineFrame.mulberry32(seed);
    }
    var a = (seed >>> 0) || 1;
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Pre-generated 128x128 deterministic procedural film grain tile
  var _grainCanvas = null;
  var _grainPatternCache = new WeakMap();

  function ensureGrainTile() {
    if (_grainCanvas) return _grainCanvas;
    if (typeof document === 'undefined') return null;
    var size = 128;
    var c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    var gctx = c.getContext('2d');
    var img = gctx.createImageData(size, size);
    var d = img.data;
    var rng = localMulberry32(0xCF570D10);
    for (var i = 0; i < d.length; i += 4) {
      var v = Math.floor(rng() * 255);
      d[i] = v;
      d[i + 1] = v;
      d[i + 2] = Math.min(255, v + 8);
      d[i + 3] = Math.floor(10 + rng() * 20);
    }
    gctx.putImageData(img, 0, 0);
    _grainCanvas = c;
    return _grainCanvas;
  }

  function getGrainPattern(ctx) {
    var tile = ensureGrainTile();
    if (!tile) return null;
    var pat = _grainPatternCache.get(ctx);
    if (!pat) {
      pat = ctx.createPattern(tile, 'repeat');
      if (pat) _grainPatternCache.set(ctx, pat);
    }
    return pat;
  }

  function roundRectPath(ctx, x, y, w, h, r) {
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

  function hexToRgba(hex, alpha) {
    if (!hex || typeof hex !== 'string') return 'rgba(34, 211, 238, ' + alpha + ')';
    if (hex.indexOf('rgba') === 0 || hex.indexOf('rgb') === 0) return hex;
    var clean = hex.replace('#', '');
    if (clean.length === 3) {
      clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
    }
    var num = parseInt(clean, 16);
    if (isNaN(num)) return 'rgba(34, 211, 238, ' + alpha + ')';
    var r = (num >> 16) & 255;
    var g = (num >> 8) & 255;
    var b = num & 255;
    return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + alpha + ')';
  }

  function isLightColor(hex) {
    if (!hex || typeof hex !== 'string' || hex[0] !== '#') return true;
    var clean = hex.replace('#', '');
    if (clean.length === 3) {
      clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
    }
    var num = parseInt(clean, 16);
    if (isNaN(num)) return true;
    var r = (num >> 16) & 255;
    var g = (num >> 8) & 255;
    var b = num & 255;
    var lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return lum > 0.54;
  }

  function formatTimecode(seconds) {
    var s = Math.max(0, seconds || 0);
    var mins = Math.floor(s / 60);
    var secs = Math.floor(s % 60);
    var frames = Math.floor((s - Math.floor(s)) * 30);
    var mm = mins < 10 ? '0' + mins : String(mins);
    var ss = secs < 10 ? '0' + secs : String(secs);
    var ff = frames < 10 ? '0' + frames : String(frames);
    return mm + ':' + ss + ':' + ff;
  }

  // Compute lifecycle visibility [0..1] for cues with start/end or explicit progress
  function computeCueLifecycle(opts, t) {
    var enterDur = opts.enterDuration !== undefined ? opts.enterDuration : 0.42;
    var exitDur = opts.exitDuration !== undefined ? opts.exitDuration : 0.30;
    var enterP = 1;
    var exitP = 0;

    if (typeof opts.progress === 'number') {
      enterP = clamp(opts.progress, 0, 1);
    } else if (typeof opts.start === 'number') {
      if (t < opts.start) return { visible: false, enterP: 0, exitP: 1, alpha: 0 };
      enterP = clamp((t - opts.start) / Math.max(0.05, enterDur), 0, 1);
    }

    if (typeof opts.exitProgress === 'number') {
      exitP = clamp(opts.exitProgress, 0, 1);
    } else if (typeof opts.end === 'number') {
      if (t > opts.end) return { visible: false, enterP: enterP, exitP: 1, alpha: 0 };
      if (t > opts.end - exitDur) {
        exitP = clamp((t - (opts.end - exitDur)) / Math.max(0.05, exitDur), 0, 1);
      }
    }

    var alpha = clamp(easeOutCubic(enterP) * (1 - easeInCubic(exitP)), 0, 1);
    return {
      visible: alpha > 0.008,
      enterP: enterP,
      exitP: exitP,
      alpha: alpha
    };
  }

  function boxesOverlap(a, b, pad) {
    var p = pad || 0;
    var ix = Math.min(a.x + a.w + p, b.x + b.w + p) - Math.max(a.x - p, b.x - p);
    var iy = Math.min(a.y + a.h + p, b.y + b.h + p) - Math.max(a.y - p, b.y - p);
    return ix > 0 && iy > 0;
  }

  // De-conflicts a candidate box against already registered boxes in the current frame
  function resolveNonOverlappingPosition(x, y, w, h, bounds, existingBoxes) {
    var minX = bounds.minX;
    var maxX = Math.max(minX, bounds.maxX - w);
    var minY = bounds.minY;
    var maxY = Math.max(minY, bounds.maxY - h);

    var cx = clamp(x, minX, maxX);
    var cy = clamp(y, minY, maxY);

    var candidate = { x: cx, y: cy, w: w, h: h };
    var hasHit = false;
    for (var i = 0; i < existingBoxes.length; i++) {
      if (boxesOverlap(candidate, existingBoxes[i], 10)) {
        hasHit = true;
        break;
      }
    }
    if (!hasHit) return { x: Math.round(cx), y: Math.round(cy) };

    // Try clean vertical and horizontal offsets inside bounds
    var dyOffsets = [h + 18, -(h + 18), (h + 18) * 2, -(h + 18) * 2, 72, -72, 130, -130];
    var dxOffsets = [0, w + 24, -(w + 24), 180, -180];

    for (var xi = 0; xi < dxOffsets.length; xi++) {
      for (var yi = 0; yi < dyOffsets.length; yi++) {
        var tx = clamp(cx + dxOffsets[xi], minX, maxX);
        var ty = clamp(cy + dyOffsets[yi], minY, maxY);
        var testBox = { x: tx, y: ty, w: w, h: h };
        var clear = true;
        for (var j = 0; j < existingBoxes.length; j++) {
          if (boxesOverlap(testBox, existingBoxes[j], 8)) {
            clear = false;
            break;
          }
        }
        if (clear) {
          return { x: Math.round(tx), y: Math.round(ty) };
        }
      }
    }

    return { x: Math.round(cx), y: Math.round(cy) };
  }

  // --------------------------------------------------------------------------
  // Active Render State
  // --------------------------------------------------------------------------
  var _activeState = {
    ctx: null,
    t: 0,
    stage: null,
    palette: DEFAULT_PALETTE,
    hasChapterBar: false
  };

  function resolvePalette(stage, overridePreset) {
    if (overridePreset && overridePreset.bg && overridePreset.accent) return overridePreset;
    if (overridePreset && overridePreset.hud) return overridePreset.hud;
    if (stage && stage.preset && stage.preset.hud) return stage.preset.hud;
    return DEFAULT_PALETTE;
  }

  var CineFrameHUD = {
    WIDTH: WIDTH,
    HEIGHT: HEIGHT,
    SAFE_ZONE: SAFE,
    lastBoxes: [],

    setFonts: function (fonts) {
      if (!fonts || typeof fonts !== 'object') return;
      if (fonts.display) {
        FONT_DISPLAY = "'" + String(fonts.display).replace(/^['"]+|['"]+$/g, '') + "', 'Bahnschrift', 'Inter', 'Segoe UI', system-ui, sans-serif";
      }
      if (fonts.sans) {
        FONT_SANS = "'" + String(fonts.sans).replace(/^['"]+|['"]+$/g, '') + "', 'Inter', 'Segoe UI', system-ui, -apple-system, sans-serif";
      }
      if (fonts.mono) {
        FONT_MONO = "'" + String(fonts.mono).replace(/^['"]+|['"]+$/g, '') + "', 'JetBrains Mono', 'Cascadia Mono', 'Consolas', ui-monospace, monospace";
      }
    },

    getFonts: function () {
      return { display: FONT_DISPLAY, sans: FONT_SANS, mono: FONT_MONO };
    },

    registerBox: function (box) {
      if (!box) return null;
      var entry = {
        id: String(box.id || ('hud-' + CineFrameHUD.lastBoxes.length)),
        kind: String(box.kind || 'generic'),
        x: Math.round(box.x * 10) / 10,
        y: Math.round(box.y * 10) / 10,
        w: Math.round(box.w * 10) / 10,
        h: Math.round(box.h * 10) / 10,
        text: String(box.text || '')
      };
      CineFrameHUD.lastBoxes.push(entry);
      return entry;
    },

    // ------------------------------------------------------------------------
    // 1. Visual Grading Pass (Vignette, Frame Reticle Ticks, Film Grain)
    // ------------------------------------------------------------------------
    drawGradingPass: function (opts) {
      opts = opts || {};
      var ctx = opts.ctx || _activeState.ctx;
      var t = typeof opts.t === 'number' ? opts.t : _activeState.t;
      var pal = opts.palette || _activeState.palette;
      if (!ctx) return;
      syncStageMetrics(opts.stage || _activeState.stage);

      ctx.save();

      // Atmospheric radial vignette
      var vigStrength = opts.vignette !== undefined ? opts.vignette : 0.44;
      if (vigStrength > 0) {
        var grad = ctx.createRadialGradient(
          WIDTH * 0.5, HEIGHT * 0.48, HEIGHT * 0.34,
          WIDTH * 0.5, HEIGHT * 0.5, WIDTH * 0.64
        );
        grad.addColorStop(0, 'rgba(0, 0, 0, 0)');
        grad.addColorStop(0.68, 'rgba(2, 6, 14, ' + (vigStrength * 0.35).toFixed(3) + ')');
        grad.addColorStop(1, 'rgba(1, 3, 9, ' + vigStrength.toFixed(3) + ')');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, WIDTH, HEIGHT);
      }

      // Optional cinematic 2.35:1 letterbox bars
      if (opts.letterbox) {
        var barH = typeof opts.letterboxHeight === 'number' ? opts.letterboxHeight : 64;
        ctx.fillStyle = '#020408';
        ctx.fillRect(0, 0, WIDTH, barH);
        ctx.fillRect(0, HEIGHT - barH, WIDTH, barH);
      }

      // Minimal documentary viewfinder corner ticks (decorative chrome)
      if (opts.frameTicks !== false) {
        var mx = 46;
        var my = 36;
        var len = 14;
        ctx.strokeStyle = hexToRgba(pal.border, 0.24);
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        // Top-left
        ctx.moveTo(mx, my + len); ctx.lineTo(mx, my); ctx.lineTo(mx + len, my);
        // Top-right
        ctx.moveTo(WIDTH - mx - len, my); ctx.lineTo(WIDTH - mx, my); ctx.lineTo(WIDTH - mx, my + len);
        // Bottom-left
        ctx.moveTo(mx, HEIGHT - my - len); ctx.lineTo(mx, HEIGHT - my); ctx.lineTo(mx + len, HEIGHT - my);
        // Bottom-right
        ctx.moveTo(WIDTH - mx - len, HEIGHT - my); ctx.lineTo(WIDTH - mx, HEIGHT - my); ctx.lineTo(WIDTH - mx, HEIGHT - my - len);
        ctx.stroke();
      }

      // Deterministic tiled procedural film grain
      if (opts.grain !== false) {
        var pat = getGrainPattern(ctx);
        if (pat) {
          var step = Math.floor(Math.max(0, t) * 24);
          var ox = (step * 43) % 128;
          var oy = (step * 71) % 128;
          ctx.save();
          ctx.globalAlpha = opts.grainAlpha !== undefined ? opts.grainAlpha : 0.28;
          ctx.translate(-ox, -oy);
          ctx.fillStyle = pat;
          ctx.fillRect(0, 0, WIDTH + 128, HEIGHT + 128);
          ctx.restore();
        }
      }

      ctx.restore();
    },

    // ------------------------------------------------------------------------
    // 2. Chapter & Retention Top Telemetry Bar
    // ------------------------------------------------------------------------
    drawChapterBar: function (opts) {
      opts = opts || {};
      var ctx = opts.ctx || _activeState.ctx;
      var t = typeof opts.t === 'number' ? opts.t : _activeState.t;
      var stage = opts.stage || _activeState.stage;
      var pal = resolvePalette(stage, opts.preset || opts.palette);
      if (!ctx) return null;
      syncStageMetrics(stage);

      var life = computeCueLifecycle(opts, t);
      if (!life.visible) return null;

      var title = String(opts.title || opts.chapter || 'DOCUMENTARY BRIEFING').toUpperCase();
      var chapterTag = opts.tag || (opts.number ? ('CH.0' + opts.number) : 'CH.01');
      var duration = (stage && stage.duration) ? stage.duration : 30;
      var chStart = typeof opts.start === 'number' ? opts.start : 0;
      var chEnd = typeof opts.end === 'number' ? opts.end : duration;
      var chProgress = typeof opts.chapterProgress === 'number'
        ? clamp(opts.chapterProgress, 0, 1)
        : clamp((t - chStart) / Math.max(0.1, chEnd - chStart), 0, 1);

      var activeShot = (stage && stage.cameraRig && stage.cameraRig.getActiveShot)
        ? stage.cameraRig.getActiveShot(t)
        : null;
      var defaultReadout = (activeShot && activeShot.fov ? ('LENS ' + Math.round(activeShot.fov) + '°  //  ') : '') +
        'TC ' + formatTimecode(t);
      var readout = String(opts.readout || opts.telemetry || defaultReadout).toUpperCase();

      var barX = SAFE.minX + 12;
      var barY = SAFE.minY + 2;
      var barW = Math.max(320, (SAFE.maxX - SAFE.minX) - 24);
      var barH = 36;

      ctx.save();
      ctx.globalAlpha = life.alpha;

      // Subtle translucent bar backing
      roundRectPath(ctx, barX, barY, barW, barH, 6);
      ctx.fillStyle = pal.bg;
      ctx.fill();
      ctx.strokeStyle = hexToRgba(pal.border, 0.28);
      ctx.lineWidth = 1;
      ctx.stroke();

      // Pulsing live telemetry beacon dot
      var pulse = 0.65 + 0.35 * Math.sin(t * 4.2);
      ctx.beginPath();
      ctx.arc(barX + 18, barY + barH * 0.5, 4, 0, Math.PI * 2);
      ctx.fillStyle = pal.accent;
      ctx.globalAlpha = life.alpha * pulse;
      ctx.fill();
      ctx.globalAlpha = life.alpha;

      // Chapter index tag
      ctx.font = '700 12px ' + FONT_MONO;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillStyle = pal.accent;
      ctx.fillText(chapterTag, barX + 32, barY + barH * 0.5 + 0.5);
      var tagW = ctx.measureText(chapterTag).width;

      // Divider tick
      var divX = barX + 32 + tagW + 12;
      ctx.strokeStyle = hexToRgba(pal.muted, 0.35);
      ctx.beginPath();
      ctx.moveTo(divX, barY + 9);
      ctx.lineTo(divX, barY + barH - 9);
      ctx.stroke();

      // Chapter title
      ctx.font = '700 13px ' + FONT_SANS;
      ctx.fillStyle = pal.text;
      var titleX = divX + 12;
      ctx.fillText(title, titleX, barY + barH * 0.5 + 0.5);
      var titleW = ctx.measureText(title).width;

      // Chapter retention progress rail
      var railX = titleX + titleW + 20;
      var railW = 156;
      var railY = barY + barH * 0.5 - 2;
      if (railX + railW < barX + barW - 340) {
        roundRectPath(ctx, railX, railY, railW, 4, 2);
        ctx.fillStyle = hexToRgba(pal.muted, 0.22);
        ctx.fill();

        roundRectPath(ctx, railX, railY, Math.max(4, railW * chProgress), 4, 2);
        ctx.fillStyle = pal.border;
        ctx.fill();
      }

      // Right-aligned telemetry / depth / timecode readout
      ctx.font = '600 12px ' + FONT_MONO;
      ctx.textAlign = 'right';
      ctx.fillStyle = pal.muted;
      ctx.fillText(readout, barX + barW - 16, barY + barH * 0.5 + 0.5);

      // Subtle bottom progress hairline across full bar
      var overallP = clamp(t / Math.max(0.1, duration), 0, 1);
      ctx.fillStyle = hexToRgba(pal.accent, 0.72);
      ctx.fillRect(barX + 4, barY + barH - 2, (barW - 8) * overallP, 1.5);

      ctx.restore();

      _activeState.hasChapterBar = true;
      return CineFrameHUD.registerBox({
        id: opts.id || 'chapter-bar',
        kind: 'chapter',
        x: barX,
        y: barY,
        w: barW,
        h: barH,
        text: chapterTag + ' ' + title
      });
    },

    // ------------------------------------------------------------------------
    // 3. Source Citation Pill (Authoritative Documentary Credibility Badge)
    // ------------------------------------------------------------------------
    drawCitation: function (opts) {
      opts = opts || {};
      var ctx = opts.ctx || _activeState.ctx;
      var t = typeof opts.t === 'number' ? opts.t : _activeState.t;
      var stage = opts.stage || _activeState.stage;
      var pal = resolvePalette(stage, opts.preset || opts.palette);
      if (!ctx) return null;
      syncStageMetrics(stage);

      var life = computeCueLifecycle(opts, t);
      if (!life.visible) return null;

      var rawSource = String(opts.source || opts.text || opts.label || 'ICPC / TELEGEOGRAPHY');
      var label = rawSource.toUpperCase().indexOf('SOURCE') === 0
        ? rawSource.toUpperCase()
        : ('SOURCE: ' + rawSource.toUpperCase());

      ctx.save();
      ctx.font = '600 12px ' + FONT_MONO;
      var textW = Math.ceil(ctx.measureText(label).width);
      var pillW = clamp(textW + 36, 160, Math.min(680, SAFE.maxX - SAFE.minX - 24));
      var pillH = 30;

      var posMode = opts.position || 'top-right';
      var baseY = _activeState.hasChapterBar ? (SAFE.minY + 48) : (SAFE.minY + 6);
      var desiredX = posMode === 'top-left' ? (SAFE.minX + 12) : (SAFE.maxX - 12 - pillW);
      var desiredY = typeof opts.y === 'number' ? opts.y : baseY;
      if (typeof opts.x === 'number') desiredX = opts.x;

      var placed = resolveNonOverlappingPosition(
        desiredX,
        desiredY,
        pillW,
        pillH,
        { minX: SAFE.minX + 8, maxX: SAFE.maxX - 8, minY: SAFE.minY + 2, maxY: SAFE.calloutMaxY },
        CineFrameHUD.lastBoxes
      );

      var slideOffset = (1 - easeOutCubic(life.enterP)) * -10;
      ctx.globalAlpha = life.alpha;
      ctx.translate(0, slideOffset);

      roundRectPath(ctx, placed.x, placed.y, pillW, pillH, 5);
      ctx.fillStyle = pal.bg;
      ctx.fill();
      ctx.strokeStyle = hexToRgba(pal.border, 0.38);
      ctx.lineWidth = 1;
      ctx.stroke();

      // Left accent bar
      ctx.fillStyle = pal.accent;
      ctx.fillRect(placed.x, placed.y + 5, 3, pillH - 10);

      // Verified square glyph
      ctx.fillStyle = pal.border;
      ctx.fillRect(placed.x + 12, placed.y + 11, 7, 7);

      ctx.fillStyle = pal.muted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, placed.x + 26, placed.y + pillH * 0.5 + 0.5);

      ctx.restore();

      return CineFrameHUD.registerBox({
        id: opts.id || ('citation-' + CineFrameHUD.lastBoxes.length),
        kind: 'citation',
        x: placed.x,
        y: placed.y,
        w: pillW,
        h: pillH,
        text: label
      });
    },

    // ------------------------------------------------------------------------
    // 4. 3D-Tracked Callout Cards (Reticle + Angled Leader Line + Telemetry Card)
    // ------------------------------------------------------------------------
    drawTrackedCallout: function (opts) {
      opts = opts || {};
      var ctx = opts.ctx || _activeState.ctx;
      var t = typeof opts.t === 'number' ? opts.t : _activeState.t;
      var stage = opts.stage || _activeState.stage;
      var pal = resolvePalette(stage, opts.preset || opts.palette);
      if (!ctx) return null;
      syncStageMetrics(stage);

      var life = computeCueLifecycle(opts, t);
      if (!life.visible) return null;

      // Resolve 3D world anchor -> 2D 1920x1080 screen coordinates
      var proj = null;
      var worldTarget = opts.target || opts.worldPos || opts.anchor;
      if (typeof worldTarget === 'function') {
        worldTarget = worldTarget(t, stage);
      }
      if (opts.screenPos && Array.isArray(opts.screenPos)) {
        proj = { x: opts.screenPos[0], y: opts.screenPos[1], visible: true };
      } else if (worldTarget && stage && typeof stage.projectToScreen === 'function') {
        proj = stage.projectToScreen(worldTarget);
      }
      if (!proj || !proj.visible) return null;

      var accent = opts.accentColor || opts.color || pal.accent;
      var borderCol = opts.danger ? pal.danger : pal.border;
      if (opts.danger) accent = pal.danger;

      var eyebrow = opts.eyebrow || opts.tag ? String(opts.eyebrow || opts.tag).toUpperCase() : '';
      var title = String(opts.title || opts.label || 'TELEMETRY NODE');
      var metric = opts.metric !== undefined ? String(opts.metric) : (opts.value !== undefined ? String(opts.value) : '');
      var unit = opts.unit ? (' ' + String(opts.unit)) : '';
      var detail = opts.detail || opts.subtitle ? String(opts.detail || opts.subtitle) : '';

      ctx.save();

      // Measure card width & height dynamically
      var padX = 18;
      var maxTextW = 190;
      if (eyebrow) {
        ctx.font = '700 11px ' + FONT_MONO;
        maxTextW = Math.max(maxTextW, ctx.measureText(eyebrow).width);
      }
      ctx.font = '700 18px ' + FONT_SANS;
      maxTextW = Math.max(maxTextW, ctx.measureText(title).width);

      var metricFontSize = 22;
      if (metric) {
        ctx.font = '800 ' + metricFontSize + 'px ' + FONT_MONO;
        var mW = ctx.measureText(metric + unit).width;
        if (mW > 470) {
          metricFontSize = Math.max(16, Math.floor(22 * (470 / mW)));
          ctx.font = '800 ' + metricFontSize + 'px ' + FONT_MONO;
          mW = ctx.measureText(metric + unit).width;
        }
        maxTextW = Math.max(maxTextW, mW);
      }
      if (detail) {
        ctx.font = '500 13px ' + FONT_SANS;
        maxTextW = Math.max(maxTextW, ctx.measureText(detail).width);
      }

      var cardW = clamp(Math.ceil(maxTextW + padX * 2 + 16), 232, Math.min(560, SAFE.calloutMaxX - SAFE.calloutMinX - 16));
      var cardH = 22;
      if (eyebrow) cardH += 17;
      cardH += 24; // title
      if (metric) cardH += 30;
      if (detail) cardH += 20;
      cardH = Math.max(68, cardH);

      var offset = Array.isArray(opts.offset)
        ? opts.offset
        : [
            typeof opts.offsetX === 'number' ? opts.offsetX : (typeof opts.dx === 'number' ? opts.dx : 145),
            typeof opts.offsetY === 'number' ? opts.offsetY : (typeof opts.dy === 'number' ? opts.dy : -118)
          ];
      var rawCardX = offset[0] >= 0 ? (proj.x + offset[0]) : (proj.x + offset[0] - cardW);
      var rawCardY = proj.y + offset[1];

      // Strictly clamp inside callout safe zone (never in caption zone)
      var minTopY = _activeState.hasChapterBar ? Math.max(SAFE.calloutMinY, SAFE.minY + 48) : SAFE.calloutMinY;
      var placed = resolveNonOverlappingPosition(
        rawCardX,
        rawCardY,
        cardW,
        cardH,
        {
          minX: SAFE.calloutMinX,
          maxX: SAFE.calloutMaxX,
          minY: minTopY,
          maxY: SAFE.calloutMaxY
        },
        CineFrameHUD.lastBoxes
      );

      var cardX = placed.x;
      var cardY = placed.y;

      var springScale = easeOutBack(clamp(life.enterP * 1.15, 0, 1), 1.28);
      var lineP = smoothstep(0, 0.55, life.enterP) * (1 - life.exitP);
      var cardAlpha = life.alpha;

      // 1) Draw 3D target reticle at projected anchor (clamped to screen for visibility)
      var rx = clamp(proj.x, 48, WIDTH - 48);
      var ry = clamp(proj.y, 48, HEIGHT - 48);
      var pulseR = 11 + 2.2 * Math.sin(t * 5.4);

      ctx.globalAlpha = cardAlpha;
      // Glowing core dot
      ctx.beginPath();
      ctx.arc(rx, ry, 3.6, 0, Math.PI * 2);
      ctx.fillStyle = accent;
      ctx.fill();

      // Inner crisp ring
      ctx.beginPath();
      ctx.arc(rx, ry, pulseR, 0, Math.PI * 2);
      ctx.strokeStyle = hexToRgba(borderCol, 0.85);
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Rotating segmented outer tech brackets
      var rot = t * 0.75;
      ctx.strokeStyle = hexToRgba(accent, 0.65);
      ctx.lineWidth = 1.4;
      for (var k = 0; k < 4; k++) {
        var a0 = rot + k * (Math.PI * 0.5) - 0.24;
        var a1 = rot + k * (Math.PI * 0.5) + 0.24;
        ctx.beginPath();
        ctx.arc(rx, ry, pulseR + 6, a0, a1);
        ctx.stroke();
      }

      // 2) Draw animated angled elbow leader-line from reticle to card attachment edge
      var cardCenterX = cardX + cardW * 0.5;
      var attachRight = rx > cardCenterX;
      var attachX = attachRight ? (cardX + cardW) : cardX;
      var attachY = clamp(cardY + 26, cardY + 16, cardY + cardH - 16);

      var dxSign = attachX >= rx ? 1 : -1;
      var dy = attachY - ry;
      var diagSpan = Math.min(Math.abs(attachX - rx) * 0.55, Math.min(68, Math.abs(dy)));
      var elbowX = rx + dxSign * diagSpan;
      var elbowY = attachY;

      if (lineP > 0.02) {
        var seg1Len = Math.hypot(elbowX - rx, elbowY - ry);
        var seg2Len = Math.hypot(attachX - elbowX, attachY - elbowY);
        var totalLen = Math.max(1, seg1Len + seg2Len);
        var drawLen = totalLen * lineP;

        ctx.beginPath();
        ctx.moveTo(rx, ry);
        if (drawLen <= seg1Len) {
          var f1 = drawLen / Math.max(1, seg1Len);
          ctx.lineTo(lerp(rx, elbowX, f1), lerp(ry, elbowY, f1));
        } else {
          ctx.lineTo(elbowX, elbowY);
          var f2 = clamp((drawLen - seg1Len) / Math.max(1, seg2Len), 0, 1);
          ctx.lineTo(lerp(elbowX, attachX, f2), lerp(elbowY, attachY, f2));
        }
        ctx.strokeStyle = hexToRgba(borderCol, 0.82);
        ctx.lineWidth = 1.6;
        ctx.stroke();

        if (drawLen > seg1Len) {
          ctx.beginPath();
          ctx.arc(elbowX, elbowY, 2.5, 0, Math.PI * 2);
          ctx.fillStyle = borderCol;
          ctx.fill();
        }
      }

      // 3) Draw glassmorphic telemetry card with subtle spring pop around attach point
      ctx.save();
      ctx.translate(attachX, attachY);
      ctx.scale(springScale, springScale);
      ctx.translate(-attachX, -attachY);

      // Soft shadow
      ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
      ctx.shadowBlur = 20;
      ctx.shadowOffsetY = 8;

      roundRectPath(ctx, cardX, cardY, cardW, cardH, 8);
      ctx.fillStyle = pal.bg;
      ctx.fill();

      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;

      ctx.strokeStyle = hexToRgba(borderCol, 0.62);
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // Accent side bar
      roundRectPath(ctx, attachRight ? (cardX + cardW - 4) : cardX, cardY + 6, 4, cardH - 12, 2);
      ctx.fillStyle = accent;
      ctx.fill();

      // Attachment port node
      ctx.beginPath();
      ctx.arc(attachX, attachY, 3.6, 0, Math.PI * 2);
      ctx.fillStyle = accent;
      ctx.fill();

      // Card typography
      var cursorY = cardY + 13;
      var textX = cardX + padX;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';

      if (eyebrow) {
        ctx.font = '700 11px ' + FONT_MONO;
        ctx.fillStyle = accent;
        ctx.fillText(eyebrow, textX, cursorY);
        cursorY += 17;
      }

      ctx.font = '700 18px ' + FONT_SANS;
      ctx.fillStyle = pal.text;
      ctx.fillText(title, textX, cursorY);
      cursorY += 24;

      if (metric) {
        ctx.font = '800 ' + metricFontSize + 'px ' + FONT_MONO;
        ctx.fillStyle = borderCol;
        ctx.fillText(metric + unit, textX, cursorY);
        cursorY += 30;
      }

      if (detail) {
        ctx.font = '500 13px ' + FONT_SANS;
        ctx.fillStyle = pal.muted;
        ctx.fillText(detail, textX, cursorY);
      }

      ctx.restore();
      ctx.restore();

      return CineFrameHUD.registerBox({
        id: opts.id || ('callout-' + CineFrameHUD.lastBoxes.length),
        kind: 'callout',
        x: cardX,
        y: cardY,
        w: cardW,
        h: cardH,
        text: [eyebrow, title, metric + unit].filter(Boolean).join(' — ')
      });
    },

    // ------------------------------------------------------------------------
    // 5. Kinetic Headline / Stat Impact Cards (Scroll-Stopping Hooks & Scale)
    // ------------------------------------------------------------------------
    drawImpactStat: function (opts) {
      opts = opts || {};
      var ctx = opts.ctx || _activeState.ctx;
      var t = typeof opts.t === 'number' ? opts.t : _activeState.t;
      var stage = opts.stage || _activeState.stage;
      var pal = resolvePalette(stage, opts.preset || opts.palette);
      if (!ctx) return null;
      syncStageMetrics(stage);

      var life = computeCueLifecycle(opts, t);
      if (!life.visible) return null;

      var eyebrow = opts.eyebrow || opts.kicker ? String(opts.eyebrow || opts.kicker).toUpperCase() : '';
      var headline = String(opts.value !== undefined ? opts.value : (opts.stat || opts.headline || opts.title || '99% OF GLOBAL DATA'));
      var sublabel = opts.label || opts.subtitle || opts.subheadline
        ? String(opts.label || opts.subtitle || opts.subheadline)
        : '';
      var accent = opts.accentColor || pal.accent;
      var align = opts.align || 'left';
      var sizeMode = opts.size || 'lg';

      var mainFontPx = sizeMode === 'xl' ? 74 : (sizeMode === 'md' ? 48 : 62);

      ctx.save();

      // Auto-fit font size if headline is very wide
      var maxMainW = Math.min(1520, Math.max(320, (SAFE.calloutMaxX - SAFE.calloutMinX) - 96));
      ctx.font = '800 ' + mainFontPx + 'px ' + FONT_DISPLAY;
      var mainW = ctx.measureText(headline).width;
      if (mainW > maxMainW) {
        mainFontPx = Math.max(30, Math.floor(mainFontPx * (maxMainW / mainW)));
        ctx.font = '800 ' + mainFontPx + 'px ' + FONT_DISPLAY;
        mainW = ctx.measureText(headline).width;
      }

      var eyeW = 0;
      if (eyebrow) {
        ctx.font = '700 13px ' + FONT_MONO;
        eyeW = ctx.measureText(eyebrow).width;
      }
      var subW = 0;
      if (sublabel) {
        ctx.font = '600 19px ' + FONT_SANS;
        subW = ctx.measureText(sublabel).width;
      }

      var padX = 26;
      var padY = 20;
      var contentW = Math.max(mainW, eyeW, subW, 220);
      var boxW = clamp(Math.ceil(contentW + padX * 2), 260, Math.min(1660, (SAFE.maxX - SAFE.minX) - 24));
      var boxH = padY * 2 + mainFontPx + 10;
      if (eyebrow) boxH += 22;
      if (sublabel) boxH += 28;

      var minTopY = _activeState.hasChapterBar ? (SAFE.minY + 52) : (SAFE.minY + 16);
      var rawX = SAFE.calloutMinX;
      if (typeof opts.x === 'number') {
        rawX = align === 'center' ? (opts.x - boxW * 0.5) : (align === 'right' ? (opts.x - boxW) : opts.x);
      } else if (align === 'center') {
        rawX = (WIDTH - boxW) * 0.5;
      } else if (align === 'right') {
        rawX = SAFE.calloutMaxX - boxW;
      }
      var rawY = typeof opts.y === 'number' ? opts.y : (minTopY + 18);

      var placed = resolveNonOverlappingPosition(
        rawX,
        rawY,
        boxW,
        boxH,
        { minX: SAFE.minX + 12, maxX: SAFE.maxX - 12, minY: minTopY, maxY: SAFE.calloutMaxY },
        CineFrameHUD.lastBoxes
      );

      var bx = placed.x;
      var by = placed.y;

      ctx.globalAlpha = life.alpha;

      // Editorial backdrop card for high-contrast legibility
      if (opts.backdrop !== false) {
        roundRectPath(ctx, bx, by, boxW, boxH, 10);
        ctx.fillStyle = pal.bg;
        ctx.fill();
        ctx.strokeStyle = hexToRgba(pal.border, 0.34);
        ctx.lineWidth = 1.25;
        ctx.stroke();

        // Top or left kinetic accent rule
        var ruleP = easeOutCubic(clamp(life.enterP * 1.2, 0, 1));
        if (align === 'center') {
          var rw = (boxW - 48) * ruleP;
          ctx.fillStyle = accent;
          ctx.fillRect(bx + (boxW - rw) * 0.5, by, rw, 4);
        } else {
          var rh = (boxH - 20) * ruleP;
          ctx.fillStyle = accent;
          ctx.fillRect(align === 'right' ? (bx + boxW - 5) : bx, by + 10, 5, rh);
        }
      }

      var anchorX = align === 'center'
        ? (bx + boxW * 0.5)
        : (align === 'right' ? (bx + boxW - padX) : (bx + padX));
      ctx.textAlign = align;
      ctx.textBaseline = 'top';

      var curY = by + padY;

      // Staggered reveal mask 1: Eyebrow
      if (eyebrow) {
        var p1 = easeOutCubic(clamp(life.enterP / 0.55, 0, 1));
        ctx.save();
        ctx.beginPath();
        ctx.rect(bx, curY - 2, boxW, 22);
        ctx.clip();
        ctx.font = '700 13px ' + FONT_MONO;
        ctx.fillStyle = accent;
        ctx.fillText(eyebrow, anchorX, curY + (1 - p1) * 18);
        ctx.restore();
        curY += 22;
      }

      // Staggered reveal mask 2: Giant Impact Stat / Headline
      var p2 = easeOutCubic(clamp((life.enterP - 0.1) / 0.68, 0, 1));
      ctx.save();
      ctx.beginPath();
      ctx.rect(bx, curY - 4, boxW, mainFontPx + 14);
      ctx.clip();
      ctx.font = '800 ' + mainFontPx + 'px ' + FONT_DISPLAY;
      ctx.fillStyle = pal.text;
      ctx.fillText(headline, anchorX, curY + (1 - p2) * (mainFontPx * 0.85));
      ctx.restore();
      curY += mainFontPx + 10;

      // Staggered reveal mask 3: Sublabel
      if (sublabel) {
        var p3 = easeOutCubic(clamp((life.enterP - 0.22) / 0.68, 0, 1));
        ctx.save();
        ctx.beginPath();
        ctx.rect(bx, curY - 2, boxW, 28);
        ctx.clip();
        ctx.font = '600 18px ' + FONT_SANS;
        ctx.fillStyle = pal.muted;
        ctx.fillText(sublabel, anchorX, curY + (1 - p3) * 22);
        ctx.restore();
      }

      ctx.restore();

      return CineFrameHUD.registerBox({
        id: opts.id || ('impact-stat-' + CineFrameHUD.lastBoxes.length),
        kind: 'headline',
        x: bx,
        y: by,
        w: boxW,
        h: boxH,
        text: [eyebrow, headline, sublabel].filter(Boolean).join(' — ')
      });
    },

    // ------------------------------------------------------------------------
    // 6. Comparison Split / Segmented Telemetry Gauge
    // ------------------------------------------------------------------------
    drawTelemetryGauge: function (opts) {
      opts = opts || {};
      var ctx = opts.ctx || _activeState.ctx;
      var t = typeof opts.t === 'number' ? opts.t : _activeState.t;
      var stage = opts.stage || _activeState.stage;
      var pal = resolvePalette(stage, opts.preset || opts.palette);
      if (!ctx) return null;
      syncStageMetrics(stage);

      var life = computeCueLifecycle(opts, t);
      if (!life.visible) return null;

      var title = String(opts.title || opts.label || 'SIGNAL INTEGRITY').toUpperCase();
      var eyebrow = opts.eyebrow ? String(opts.eyebrow).toUpperCase() : 'LIVE TELEMETRY';
      var maxVal = typeof opts.max === 'number' && opts.max > 0 ? opts.max : 100;
      var rawVal = typeof opts.value === 'number' ? opts.value : 0.99;
      var normRatio = rawVal <= 1 && opts.max === undefined ? clamp(rawVal, 0, 1) : clamp(rawVal / maxVal, 0, 1);

      var fillProgress = normRatio * easeOutCubic(clamp(life.enterP * 1.1, 0, 1));
      var status = opts.status || 'nominal';
      var barColor = (status === 'critical' || status === 'danger')
        ? pal.danger
        : (status === 'warning' ? pal.accent : pal.border);

      var displayStr = opts.displayValue !== undefined
        ? String(opts.displayValue)
        : (rawVal <= 1 && opts.max === undefined
          ? ((fillProgress * 100).toFixed(1) + (opts.unit || '%'))
          : (Math.round(rawVal * easeOutCubic(life.enterP)).toLocaleString('en-US') + (opts.unit ? ' ' + opts.unit : '')));

      var hasCompare = opts.compareLabel !== undefined;
      var boxW = clamp(opts.width || 396, 260, Math.min(640, (SAFE.maxX - SAFE.minX) - 24));
      var boxH = hasCompare ? 114 : 94;

      var minTopY = _activeState.hasChapterBar ? (SAFE.minY + 52) : (SAFE.minY + 16);
      var desiredX = typeof opts.x === 'number' ? opts.x : SAFE.calloutMinX;
      var desiredY = typeof opts.y === 'number' ? opts.y : (SAFE.calloutMaxY - boxH - 12);

      var placed = resolveNonOverlappingPosition(
        desiredX,
        desiredY,
        boxW,
        boxH,
        { minX: SAFE.minX + 12, maxX: SAFE.maxX - 12, minY: minTopY, maxY: SAFE.calloutMaxY },
        CineFrameHUD.lastBoxes
      );

      var bx = placed.x;
      var by = placed.y;

      ctx.save();
      ctx.globalAlpha = life.alpha;

      roundRectPath(ctx, bx, by, boxW, boxH, 8);
      ctx.fillStyle = pal.bg;
      ctx.fill();
      ctx.strokeStyle = hexToRgba(barColor, 0.52);
      ctx.lineWidth = 1.3;
      ctx.stroke();

      // Header row: Eyebrow + Title on left, live numeric counter on right
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      ctx.font = '700 10px ' + FONT_MONO;
      ctx.fillStyle = pal.muted;
      ctx.fillText(eyebrow, bx + 16, by + 12);

      ctx.font = '700 15px ' + FONT_SANS;
      ctx.fillStyle = pal.text;
      ctx.fillText(title, bx + 16, by + 27);

      ctx.textAlign = 'right';
      ctx.font = '800 22px ' + FONT_MONO;
      ctx.fillStyle = barColor;
      ctx.fillText(displayStr, bx + boxW - 16, by + 19);

      // Segmented meter bar
      var segments = clamp(Math.round(opts.segments || 24), 8, 40);
      var meterX = bx + 16;
      var meterY = by + 56;
      var meterW = boxW - 32;
      var meterH = 18;
      var gap = 3;
      var segW = (meterW - gap * (segments - 1)) / segments;
      var activeSegs = fillProgress * segments;

      for (var s = 0; s < segments; s++) {
        var sx = meterX + s * (segW + gap);
        var segFill = clamp(activeSegs - s, 0, 1);
        roundRectPath(ctx, sx, meterY, segW, meterH, 2);
        ctx.fillStyle = hexToRgba(pal.muted, 0.18);
        ctx.fill();

        if (segFill > 0.01) {
          roundRectPath(ctx, sx, meterY, segW * segFill, meterH, 2);
          ctx.fillStyle = s > segments * 0.82 && status !== 'nominal' ? pal.danger : barColor;
          ctx.fill();
        }
      }

      // Optional comparison split caption row
      if (hasCompare) {
        var compRight = opts.compareValue !== undefined
          ? String(opts.compareValue)
          : ((100 - normRatio * 100).toFixed(1) + '%');
        ctx.font = '600 11px ' + FONT_MONO;
        ctx.textAlign = 'left';
        ctx.fillStyle = barColor;
        ctx.fillText('■ ' + title + ': ' + displayStr, meterX, meterY + 26);

        ctx.textAlign = 'right';
        ctx.fillStyle = pal.accent;
        ctx.fillText('□ ' + String(opts.compareLabel).toUpperCase() + ': ' + compRight, bx + boxW - 16, meterY + 26);
      }

      ctx.restore();

      return CineFrameHUD.registerBox({
        id: opts.id || ('gauge-' + CineFrameHUD.lastBoxes.length),
        kind: 'gauge',
        x: bx,
        y: by,
        w: boxW,
        h: boxH,
        text: title + ' ' + displayStr
      });
    },

    // ------------------------------------------------------------------------
    // 7. High-Retention Word-Synced Viral Captions (3–4 Word Phrases)
    // ------------------------------------------------------------------------
    buildCaptionPhrases: function (manifest) {
      if (!manifest) return [];
      if (Array.isArray(manifest.__cfPhrases)) return manifest.__cfPhrases;

      var rawWords = [];
      if (Array.isArray(manifest.words) && manifest.words.length > 0) {
        for (var i = 0; i < manifest.words.length; i++) {
          var w = manifest.words[i];
          var txt = String(w.word !== undefined ? w.word : (w.text !== undefined ? w.text : (w.w || ''))).trim();
          if (!txt) continue;
          var ws = typeof w.start === 'number' ? w.start : (typeof w.s === 'number' ? w.s : 0);
          var we = typeof w.end === 'number' ? w.end : (typeof w.e === 'number' ? w.e : ws + 0.25);
          rawWords.push({ word: txt, start: ws, end: Math.max(ws + 0.04, we) });
        }
      } else if (Array.isArray(manifest.segments) && manifest.segments.length > 0) {
        // Fallback word synthesizer from sentence segments if word-level array omitted
        for (var si = 0; si < manifest.segments.length; si++) {
          var seg = manifest.segments[si];
          var segText = String(seg.text || '').trim();
          if (!segText) continue;
          var tokens = segText.split(/\s+/);
          var s0 = typeof seg.start === 'number' ? seg.start : 0;
          var s1 = typeof seg.end === 'number' ? seg.end : (s0 + tokens.length * 0.34);
          var step = (s1 - s0) / Math.max(1, tokens.length);
          for (var ti = 0; ti < tokens.length; ti++) {
            rawWords.push({
              word: tokens[ti],
              start: s0 + ti * step,
              end: s0 + (ti + 1) * step
            });
          }
        }
      }

      // Group into punchy 3–4 word phrases cleanly aligned to sentence/clause boundaries
      var phrases = [];
      var bucket = [];
      for (var k = 0; k < rawWords.length; k++) {
        var cur = rawWords[k];
        var next = k + 1 < rawWords.length ? rawWords[k + 1] : null;
        bucket.push(cur);

        var endsSentence = /[.!?;:—]$/.test(cur.word);
        var endsClause = /[,]$/.test(cur.word) && bucket.length >= 2;
        var hasPauseGap = next ? ((next.start - cur.end) > 0.32) : true;
        var hitMax = bucket.length >= 4;
        var hitSweetSpotBeforeLongWord = bucket.length === 3 && next && (next.word.length >= 9 || /[.!?]$/.test(cur.word));

        if (endsSentence || endsClause || hasPauseGap || hitMax || hitSweetSpotBeforeLongWord || !next) {
          phrases.push({
            start: bucket[0].start,
            end: bucket[bucket.length - 1].end,
            words: bucket,
            text: bucket.map(function (item) { return item.word; }).join(' ')
          });
          bucket = [];
        }
      }

      manifest.__cfPhrases = phrases;
      return phrases;
    },

    drawCaptions: function (t, manifest, preset, opts) {
      opts = opts || {};
      var ctx = opts.ctx || _activeState.ctx;
      var stage = opts.stage || _activeState.stage;
      var pal = resolvePalette(stage, preset);
      if (!ctx || !manifest) return null;
      syncStageMetrics(stage);

      var phrases = CineFrameHUD.buildCaptionPhrases(manifest);
      if (!phrases.length) return null;

      var activePhrase = null;
      for (var i = 0; i < phrases.length; i++) {
        var p = phrases[i];
        var nextStart = (i + 1 < phrases.length) ? phrases[i + 1].start : Infinity;
        var tailHold = Math.min(0.18, Math.max(0, nextStart - p.end - 0.02));
        if (t >= p.start - 0.04 && t <= p.end + tailHold) {
          activePhrase = p;
          break;
        }
      }
      if (!activePhrase) return null;

      // Determine active spoken word index within phrase
      var activeIdx = 0;
      for (var wi = 0; wi < activePhrase.words.length; wi++) {
        var wd = activePhrase.words[wi];
        if (t >= wd.start - 0.02) {
          activeIdx = wi;
        }
      }
      var activeWordObj = activePhrase.words[activeIdx];
      var wordElapsed = Math.max(0, t - activeWordObj.start);
      // Smooth scale pop (peaks at 1.08x around 70ms, settles cleanly)
      var popWave = Math.sin(clamp(wordElapsed / 0.22, 0, 1) * Math.PI);
      var activeScale = 1.0 + 0.08 * popWave;

      var powerRegex = /(\d|%|km|mi|volts?|kv|mw|gbps|tbps|million|billion|trillion|global|shark|sharks|fiber|cable|cables|internet|abyss|laser|light|ocean|fault|armor|electric)/i;

      ctx.save();

      // Measure phrase layout & scale font if needed to stay well inside safe width
      var maxCaptionTextW = Math.min(1300, Math.max(300, (SAFE.maxX - SAFE.minX) - 100));
      var fontSize = 36;
      var spaceGap = 15;
      var wordMetrics = [];
      var totalTextW = 0;

      for (var pass = 0; pass < 2; pass++) {
        ctx.font = '800 ' + fontSize + 'px ' + FONT_SANS;
        wordMetrics = [];
        totalTextW = 0;
        for (var m = 0; m < activePhrase.words.length; m++) {
          var wStr = activePhrase.words[m].word;
          var ww = Math.ceil(ctx.measureText(wStr).width);
          wordMetrics.push({ text: wStr, width: ww });
          totalTextW += ww + (m > 0 ? spaceGap : 0);
        }
        if (totalTextW <= maxCaptionTextW) break;
        fontSize = Math.max(22, Math.floor(fontSize * (maxCaptionTextW / totalTextW)));
        spaceGap = Math.max(9, Math.round(fontSize * 0.4));
      }

      var padX = 30;
      var pillW = clamp(totalTextW + padX * 2, 220, Math.min(1400, (SAFE.maxX - SAFE.minX) - 24));
      var pillH = Math.round(fontSize + 30);
      var centerX = Math.round(WIDTH * 0.5);
      var centerY = SAFE.captionCenterY;
      var pillX = Math.round(centerX - pillW * 0.5);
      var pillY = Math.round(centerY - pillH * 0.5);

      // Subtle phrase entrance fade
      var phraseAge = clamp((t - (activePhrase.start - 0.04)) / 0.1, 0, 1);
      ctx.globalAlpha = easeOutCubic(phraseAge);

      // High-contrast dark rounded backdrop pill
      ctx.shadowColor = 'rgba(0, 0, 0, 0.68)';
      ctx.shadowBlur = 24;
      ctx.shadowOffsetY = 8;

      roundRectPath(ctx, pillX, pillY, pillW, pillH, 15);
      ctx.fillStyle = 'rgba(5, 9, 18, 0.88)';
      ctx.fill();

      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;

      ctx.strokeStyle = hexToRgba(pal.border, 0.34);
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // Render each word with active pill + 1.08x pop + power-word accent tint
      var cursorX = centerX - totalTextW * 0.5;
      ctx.font = '800 ' + fontSize + 'px ' + FONT_SANS;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      var darkInkOnAccent = isLightColor(pal.accent);

      for (var j = 0; j < wordMetrics.length; j++) {
        var wm = wordMetrics[j];
        var wordCenterX = cursorX + wm.width * 0.5;
        var isCurrent = j === activeIdx;
        var isPower = powerRegex.test(wm.text);

        ctx.save();
        ctx.translate(wordCenterX, centerY);
        if (isCurrent) {
          ctx.scale(activeScale, activeScale);

          // Animated accent highlight pill behind active spoken word
          var hlPadX = 10;
          var hlW = wm.width + hlPadX * 2;
          var hlH = fontSize + 14;
          roundRectPath(ctx, -hlW * 0.5, -hlH * 0.5, hlW, hlH, 9);
          ctx.fillStyle = pal.accent;
          ctx.fill();

          ctx.fillStyle = darkInkOnAccent ? '#060b14' : '#ffffff';
          ctx.fillText(wm.text, 0, 1);
        } else {
          // Crisp dark stroke/shadow for high contrast
          ctx.lineWidth = 4;
          ctx.lineJoin = 'round';
          ctx.strokeStyle = 'rgba(2, 6, 14, 0.85)';
          ctx.strokeText(wm.text, 0, 1);

          ctx.fillStyle = isPower ? pal.accent : pal.text;
          ctx.fillText(wm.text, 0, 1);
        }
        ctx.restore();

        cursorX += wm.width + spaceGap;
      }

      ctx.restore();

      return CineFrameHUD.registerBox({
        id: 'viral-caption',
        kind: 'caption',
        x: pillX,
        y: pillY,
        w: pillW,
        h: pillH,
        text: activePhrase.text
      });
    },

    // ------------------------------------------------------------------------
    // 8. Studio Safe-Zone & Bounding Box Inspector Overlay (Interactive Only)
    // ------------------------------------------------------------------------
    drawSafeZonesOverlay: function (ctx, stage) {
      if (!ctx) return;
      syncStageMetrics(stage);
      ctx.save();

      // Action/Title Safe Margin
      ctx.setLineDash([8, 6]);
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.55)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(SAFE.minX, SAFE.minY, SAFE.maxX - SAFE.minX, SAFE.maxY - SAFE.minY);

      // Callout ceiling / Caption floor divider
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.5)';
      ctx.beginPath();
      ctx.moveTo(SAFE.minX, SAFE.captionFloorY);
      ctx.lineTo(SAFE.maxX, SAFE.captionFloorY);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.font = '600 11px ' + FONT_MONO;
      ctx.fillStyle = 'rgba(34, 211, 238, 0.85)';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText('SAFE ZONE [' + SAFE.minX + ',' + SAFE.minY + ' -> ' + SAFE.maxX + ',' + SAFE.maxY + ']', SAFE.minX + 6, SAFE.minY - 4);

      ctx.fillStyle = 'rgba(245, 158, 11, 0.85)';
      ctx.fillText('CAPTION EXCLUSION ZONE (Y > ' + SAFE.captionFloorY + ')', SAFE.minX + 6, SAFE.captionFloorY - 4);

      // Draw bounding boxes of all active HUD elements
      for (var i = 0; i < CineFrameHUD.lastBoxes.length; i++) {
        var b = CineFrameHUD.lastBoxes[i];
        ctx.strokeStyle = b.kind === 'caption' ? 'rgba(245, 158, 11, 0.8)' : 'rgba(16, 185, 129, 0.75)';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(b.x, b.y, b.w, b.h);
        ctx.fillStyle = 'rgba(16, 185, 129, 0.9)';
        ctx.fillText(b.kind.toUpperCase(), b.x + 4, b.y - 2);
      }

      ctx.restore();
    },

    // ------------------------------------------------------------------------
    // Master Deterministic Frame Render Entry Point
    // ------------------------------------------------------------------------
    render: function (t, stage) {
      if (!stage || !stage.hudCtx) return;
      var ctx = stage.hudCtx;
      var pal = resolvePalette(stage);

      CineFrameHUD.lastBoxes = [];
      _activeState.ctx = ctx;
      _activeState.t = t;
      _activeState.stage = stage;
      _activeState.palette = pal;
      _activeState.hasChapterBar = false;
      syncStageMetrics(stage);

      ctx.clearRect(0, 0, WIDTH, HEIGHT);

      // 1. Atmospheric Visual Grading Pass
      if (stage.gradingOptions !== false) {
        CineFrameHUD.drawGradingPass(
          typeof stage.gradingOptions === 'object' ? stage.gradingOptions : {}
        );
      }

      // 2. Declarative Chapter Top Bar (if configured on stage)
      if (Array.isArray(stage.chapters) && stage.chapters.length > 0) {
        var activeCh = null;
        var chIdx = 0;
        for (var ci = 0; ci < stage.chapters.length; ci++) {
          var ch = stage.chapters[ci];
          var cs = typeof ch.start === 'number' ? ch.start : 0;
          var ce = typeof ch.end === 'number' ? ch.end : stage.duration;
          if (t >= cs && (t < ce || ci === stage.chapters.length - 1)) {
            activeCh = ch;
            chIdx = ci + 1;
            break;
          }
        }
        if (activeCh) {
          CineFrameHUD.drawChapterBar(Object.assign({ number: chIdx }, activeCh));
        }
      } else if (stage.topBarConfig) {
        CineFrameHUD.drawChapterBar(stage.topBarConfig);
      }

      // 3. Declarative HUD Cues (if registered via stage.setHudCues / stage.addHudCue)
      if (Array.isArray(stage.hudCues) && stage.hudCues.length > 0) {
        for (var i = 0; i < stage.hudCues.length; i++) {
          var cue = stage.hudCues[i];
          if (!cue) continue;
          var cs0 = typeof cue.start === 'number' ? cue.start : 0;
          var ce0 = typeof cue.end === 'number' ? cue.end : stage.duration;
          if (t < cs0 || t > ce0) continue;

          var kind = String(cue.kind || cue.type || 'callout').toLowerCase();
          if (kind === 'chapter' || kind === 'topbar') {
            CineFrameHUD.drawChapterBar(cue);
          } else if (kind === 'citation' || kind === 'source') {
            CineFrameHUD.drawCitation(cue);
          } else if (kind === 'callout' || kind === 'trackedcallout') {
            CineFrameHUD.drawTrackedCallout(cue);
          } else if (kind === 'impactstat' || kind === 'headline' || kind === 'stat') {
            CineFrameHUD.drawImpactStat(cue);
          } else if (kind === 'telemetrygauge' || kind === 'gauge' || kind === 'comparison') {
            CineFrameHUD.drawTelemetryGauge(cue);
          }
        }
      }

      // 4. Imperative User HUD Callbacks (stage.onHud / projectConfig.onHud)
      if (Array.isArray(stage._hudCallbacks)) {
        for (var hi = 0; hi < stage._hudCallbacks.length; hi++) {
          stage._hudCallbacks[hi](CineFrameHUD, t, stage);
        }
      }

      // 5. Word-Synced High-Retention Viral Captions (Lower Safe Zone)
      if (stage.captionsEnabled !== false && stage.manifest) {
        CineFrameHUD.drawCaptions(t, stage.manifest, pal);
      }

      // 6. Optional Interactive Safe-Zone Overlay (never active in headless QA/render unless toggled)
      if (stage.showSafeZones) {
        CineFrameHUD.drawSafeZonesOverlay(ctx, stage);
      }
    }
  };

  // Convenient method aliases
  CineFrameHUD.drawHeadline = CineFrameHUD.drawImpactStat;
  CineFrameHUD.drawKineticHeadline = CineFrameHUD.drawImpactStat;
  CineFrameHUD.drawCallout = CineFrameHUD.drawTrackedCallout;
  CineFrameHUD.drawGauge = CineFrameHUD.drawTelemetryGauge;

  global.CineFrameHUD = CineFrameHUD;
})(typeof window !== 'undefined' ? window : globalThis);
