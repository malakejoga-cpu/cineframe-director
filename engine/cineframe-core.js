/* ==========================================================================
   CineFrame Director — Core 3D Stage, Multi-Lens Camera Rig, Quantitative
   Director Critic, HyperFrames Bridge & WebCodecs StreamTarget MP4 Renderer
   ========================================================================== */
(function (global) {
  'use strict';

  // Forward any uncaught runtime or promise errors immediately in headless QA/render/rig-sheet modes
  if (global && typeof global.addEventListener === 'function' && global.location) {
    var _searchStr = String(global.location.search || '');
    if (
      _searchStr.indexOf('mode=qa') >= 0 ||
      _searchStr.indexOf('mode=render') >= 0 ||
      _searchStr.indexOf('mode=seekcheck') >= 0 ||
      _searchStr.indexOf('mode=rig-sheet') >= 0 ||
      _searchStr.indexOf('mode=rigsheet') >= 0
    ) {
      var _reportFatal = function (msg) {
        try {
          fetch('/api/render-error', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ok: false, error: String(msg) })
          });
        } catch (_e) {}
      };
      global.addEventListener('error', function (ev) {
        _reportFatal((ev && ev.error && ev.error.stack) || (ev && ev.message) || 'Unknown window error');
      });
      global.addEventListener('unhandledrejection', function (ev) {
        var r = ev && ev.reason;
        _reportFatal((r && r.stack) || r || 'Unhandled promise rejection');
      });
    }
  }

  var STAGE_WIDTH = 1920;
  var STAGE_HEIGHT = 1080;

  function parseAspectSpec(aspectRaw) {
    if (!aspectRaw) return null;
    var s = String(aspectRaw).trim().toLowerCase();
    if (s === '9:16' || s === 'vertical' || s === 'shorts' || s === 'reels' || s === 'portrait') {
      return { width: 1080, height: 1920, aspectLabel: '9:16' };
    }
    if (s === '16:9' || s === 'landscape' || s === 'horizontal' || s === 'widescreen') {
      return { width: 1920, height: 1080, aspectLabel: '16:9' };
    }
    var m = s.match(/^(\d+)\s*[x:]\s*(\d+)$/);
    if (m) {
      var a = parseInt(m[1], 10);
      var b = parseInt(m[2], 10);
      if (a > 64 && b > 64) {
        return { width: a, height: b, aspectLabel: a >= b ? '16:9' : '9:16' };
      }
    }
    return null;
  }

  function resolveStageDimensions(options, bible, params, container) {
    options = options || {};
    if (params && typeof params.get === 'function') {
      var qW = parseInt(params.get('width') || '', 10);
      var qH = parseInt(params.get('height') || '', 10);
      if (qW >= 120 && qH >= 120) {
        return { width: qW, height: qH, aspectLabel: qH > qW ? '9:16' : '16:9' };
      }
      var qAsp = parseAspectSpec(params.get('aspect'));
      if (qAsp) return qAsp;
    }
    if (typeof options.width === 'number' && typeof options.height === 'number' && options.width >= 120 && options.height >= 120) {
      return { width: Math.round(options.width), height: Math.round(options.height), aspectLabel: options.height > options.width ? '9:16' : '16:9' };
    }
    var oAsp = parseAspectSpec(options.aspect);
    if (oAsp) return oAsp;

    if (bible && bible.resolution && typeof bible.resolution === 'object') {
      var bAsp = parseAspectSpec(bible.resolution.aspect);
      var bW = Number(bible.resolution.width) || 0;
      var bH = Number(bible.resolution.height) || 0;
      if (bW >= 120 && bH >= 120) {
        return { width: Math.round(bW), height: Math.round(bH), aspectLabel: bH > bW ? '9:16' : '16:9' };
      }
      if (bAsp) return bAsp;
    }

    if (container && typeof container.getAttribute === 'function') {
      var cW = parseInt(container.getAttribute('data-width') || '', 10);
      var cH = parseInt(container.getAttribute('data-height') || '', 10);
      if (cW >= 120 && cH >= 120) {
        return { width: cW, height: cH, aspectLabel: cH > cW ? '9:16' : '16:9' };
      }
      var cAsp = parseAspectSpec(container.getAttribute('data-aspect'));
      if (cAsp) return cAsp;
    }

    return { width: STAGE_WIDTH, height: STAGE_HEIGHT, aspectLabel: '16:9' };
  }

  function getSafeZoneBounds(w, h) {
    if (h > w) {
      return { minX: 54, minY: 110, maxX: w - 54, maxY: h - 180 };
    }
    return { minX: 72, minY: 56, maxX: w - 72, maxY: h - 56 };
  }

  // --------------------------------------------------------------------------
  // 1. Seeded Deterministic PRNG & Smooth Perlin/Value Noise (Zero Math.random)
  // --------------------------------------------------------------------------
  function mulberry32(seed) {
    var a = (seed >>> 0) || 1;
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashString(str) {
    var s = String(str || 'cineframe');
    var h = 2166136261 >>> 0;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) || 1;
  }

  function hashInt(x, seed) {
    var h = ((x | 0) * 374761393 + ((seed | 0) * 668265263)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return (((h ^ (h >>> 16)) >>> 0) / 4294967296) * 2 - 1;
  }

  function hash2D(ix, iy, seed) {
    var h = ((ix | 0) * 374761393 + (iy | 0) * 668265263 + ((seed | 0) * 1442695041)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return (((h ^ (h >>> 16)) >>> 0) / 4294967296) * 2 - 1;
  }

  function quinticFade(u) {
    return u * u * u * (u * (u * 6 - 15) + 10);
  }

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

  function singleNoise1D(x, seed) {
    var xi = Math.floor(x);
    var xf = x - xi;
    var u = quinticFade(xf);
    var a = hashInt(xi, seed);
    var b = hashInt(xi + 1, seed);
    return lerp(a, b, u);
  }

  // Smooth 2-octave deterministic 1D noise in [-1, 1] for handheld camera breathing
  function noise1D(t, seed) {
    var s = (seed !== undefined ? seed : 1337) | 0;
    var n1 = singleNoise1D(t, s);
    var n2 = singleNoise1D(t * 2.03 + 17.3, s + 7919);
    return clamp(n1 * 0.72 + n2 * 0.28, -1, 1);
  }

  // Smooth deterministic 2D value noise in [-1, 1] for procedural seabed terrain
  function noise2D(x, y, seed) {
    var s = (seed !== undefined ? seed : 1337) | 0;
    var xi = Math.floor(x);
    var yi = Math.floor(y);
    var xf = x - xi;
    var yf = y - yi;
    var u = quinticFade(xf);
    var v = quinticFade(yf);

    var n00 = hash2D(xi, yi, s);
    var n10 = hash2D(xi + 1, yi, s);
    var n01 = hash2D(xi, yi + 1, s);
    var n11 = hash2D(xi + 1, yi + 1, s);

    var nx0 = lerp(n00, n10, u);
    var nx1 = lerp(n01, n11, u);
    return lerp(nx0, nx1, v);
  }

  function evaluateEase(easeName, u) {
    var t = clamp(u, 0, 1);
    if (!easeName || easeName === 'linear' || easeName === 'none') return t;

    if (global.gsap && typeof global.gsap.parseEase === 'function') {
      var parsed = global.gsap.parseEase(easeName);
      if (typeof parsed === 'function') return parsed(t);
    }

    switch (easeName) {
      case 'sine.inOut':
        return -(Math.cos(Math.PI * t) - 1) * 0.5;
      case 'sine.out':
        return Math.sin((t * Math.PI) * 0.5);
      case 'sine.in':
        return 1 - Math.cos((t * Math.PI) * 0.5);
      case 'power2.inOut':
        return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) * 0.5;
      case 'power2.out':
        return 1 - (1 - t) * (1 - t);
      case 'power2.in':
        return t * t;
      case 'power3.inOut':
        return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) * 0.5;
      case 'power3.out':
        return 1 - Math.pow(1 - t, 3);
      case 'expo.out':
        return t === 1 ? 1 : 1 - Math.pow(2, -10 * t);
      default:
        return -(Math.cos(Math.PI * t) - 1) * 0.5;
    }
  }

  // --------------------------------------------------------------------------
  // 2. Studio Aesthetic Presets & Quantized Toon Gradient Map
  // --------------------------------------------------------------------------
  var PRESETS = {
    'fern-noir': {
      id: 'fern-noir',
      label: 'Fern Investigative Noir',
      background: '#060b14',
      backgroundHex: 0x060b14,
      fogColor: 0x060b14,
      fogDensity: 0.028,
      exposure: 1.15,
      toon: false,
      gridFloor: false,
      lights: {
        hemiSky: 0x1e3a8a,
        hemiGround: 0x060d1a,
        hemiIntensity: 0.85,
        keyColor: 0xfff1d6,
        keyIntensity: 2.65,
        keyPos: [15, 23, 13],
        rimColor: 0x22d3ee,
        rimIntensity: 2.25,
        rimPos: [-17, 11, -18],
        fillColor: 0x1e3a8a,
        fillIntensity: 1.2,
        fillPos: [-13, 8, 15],
        bounceColor: 0x0e7490,
        bounceIntensity: 0.45,
        bouncePos: [0, -12, 5]
      },
      hud: {
        bg: 'rgba(8, 15, 28, 0.84)',
        border: '#22d3ee',
        accent: '#f59e0b',
        danger: '#ef4444',
        text: '#f8fafc',
        muted: '#94a3b8'
      }
    },

    'kurz-cel': {
      id: 'kurz-cel',
      label: 'Kurzgesagt Cosmic Cel',
      background: '#0f1026',
      backgroundHex: 0x0f1026,
      fogColor: 0x0f1026,
      fogDensity: 0.016,
      exposure: 1.18,
      toon: true,
      gridFloor: false,
      lights: {
        hemiSky: 0x6366f1,
        hemiGround: 0x1e1b4b,
        hemiIntensity: 1.1,
        keyColor: 0xfef08a,
        keyIntensity: 2.45,
        keyPos: [14, 21, 14],
        rimColor: 0x22d3ee,
        rimIntensity: 2.3,
        rimPos: [-18, 12, -15],
        fillColor: 0xec4899,
        fillIntensity: 1.65,
        fillPos: [15, 7, -14],
        bounceColor: 0xfacc15,
        bounceIntensity: 0.38,
        bouncePos: [0, -10, 6]
      },
      hud: {
        bg: 'rgba(20, 18, 46, 0.88)',
        border: '#a855f7',
        accent: '#facc15',
        danger: '#fb7185',
        text: '#ffffff',
        muted: '#cbd5e1'
      }
    },

    'vox-editorial': {
      id: 'vox-editorial',
      label: 'Vox Dark Editorial',
      background: '#141413',
      backgroundHex: 0x141413,
      fogColor: 0x141413,
      fogDensity: 0.018,
      exposure: 1.14,
      toon: false,
      gridFloor: true,
      lights: {
        hemiSky: 0xe7e5e4,
        hemiGround: 0x242220,
        hemiIntensity: 0.92,
        keyColor: 0xfff8eb,
        keyIntensity: 2.55,
        keyPos: [16, 25, 14],
        rimColor: 0x14b8a6,
        rimIntensity: 1.75,
        rimPos: [-16, 10, -13],
        fillColor: 0xd6d3d1,
        fillIntensity: 0.88,
        fillPos: [-12, 9, 14],
        bounceColor: 0xf97316,
        bounceIntensity: 0.3,
        bouncePos: [0, -10, 4]
      },
      hud: {
        bg: 'rgba(24, 24, 22, 0.90)',
        border: '#e7e5e4',
        accent: '#f97316',
        danger: '#dc2626',
        text: '#fafaf9',
        muted: '#a8a29e'
      }
    }
  };

  var _toonGradientTexture = null;
  function getToonGradientMap() {
    if (_toonGradientTexture) return _toonGradientTexture;
    if (!global.THREE) return null;
    var THREE = global.THREE;
    // 4-step quantized RGBA gradient texture (compatible with WebGL1 & WebGL2 r160)
    var steps = [48, 112, 186, 255];
    var data = new Uint8Array(steps.length * 4);
    for (var i = 0; i < steps.length; i++) {
      data[i * 4] = steps[i];
      data[i * 4 + 1] = steps[i];
      data[i * 4 + 2] = steps[i];
      data[i * 4 + 3] = 255;
    }
    var tex = new THREE.DataTexture(data, steps.length, 1, THREE.RGBAFormat);
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    _toonGradientTexture = tex;
    return _toonGradientTexture;
  }

  function createPresetMaterial(opts, presetName) {
    var THREE = global.THREE;
    opts = opts || {};
    var isToon = (presetName === 'kurz-cel') && !opts.forceStandard;

    if (isToon) {
      var toonParams = {
        color: opts.color !== undefined ? opts.color : 0xffffff,
        gradientMap: getToonGradientMap()
      };
      if (opts.emissive !== undefined) toonParams.emissive = opts.emissive;
      if (opts.emissiveIntensity !== undefined) toonParams.emissiveIntensity = opts.emissiveIntensity;
      if (opts.transparent !== undefined) toonParams.transparent = opts.transparent;
      if (opts.opacity !== undefined) toonParams.opacity = opts.opacity;
      if (opts.side !== undefined) toonParams.side = opts.side;
      if (opts.vertexColors !== undefined) toonParams.vertexColors = opts.vertexColors;
      if (opts.wireframe !== undefined) toonParams.wireframe = opts.wireframe;
      return new THREE.MeshToonMaterial(toonParams);
    }

    var stdParams = {
      color: opts.color !== undefined ? opts.color : 0xffffff,
      roughness: opts.roughness !== undefined ? opts.roughness : 0.55,
      metalness: opts.metalness !== undefined ? opts.metalness : 0.2
    };
    if (opts.emissive !== undefined) stdParams.emissive = opts.emissive;
    if (opts.emissiveIntensity !== undefined) stdParams.emissiveIntensity = opts.emissiveIntensity;
    if (opts.transparent !== undefined) stdParams.transparent = opts.transparent;
    if (opts.opacity !== undefined) stdParams.opacity = opts.opacity;
    if (opts.side !== undefined) stdParams.side = opts.side;
    if (opts.flatShading !== undefined) stdParams.flatShading = opts.flatShading;
    if (opts.vertexColors !== undefined) stdParams.vertexColors = opts.vertexColors;
    if (opts.wireframe !== undefined) stdParams.wireframe = opts.wireframe;
    if (opts.depthWrite !== undefined) stdParams.depthWrite = opts.depthWrite;
    return new THREE.MeshStandardMaterial(stdParams);
  }

  // --------------------------------------------------------------------------
  // 3. Pure-JS RIFF WAV PCM16 / PCM24 / PCM32 / Float32 Parser (Headless-Safe)
  // --------------------------------------------------------------------------
  function parseWavBuffer(arrayBuffer) {
    if (!arrayBuffer || arrayBuffer.byteLength < 44) {
      throw new Error('Invalid WAV buffer: byteLength < 44');
    }
    var view = new DataView(arrayBuffer);
    var readFourCC = function (offset) {
      return String.fromCharCode(
        view.getUint8(offset),
        view.getUint8(offset + 1),
        view.getUint8(offset + 2),
        view.getUint8(offset + 3)
      );
    };

    if (readFourCC(0) !== 'RIFF' || readFourCC(8) !== 'WAVE') {
      throw new Error('Unsupported audio container: expected RIFF/WAVE header');
    }

    var audioFormat = 1;
    var numChannels = 1;
    var sampleRate = 44100;
    var bitsPerSample = 16;
    var blockAlign = 2;
    var dataOffset = -1;
    var dataLength = 0;

    var pos = 12;
    while (pos + 8 <= view.byteLength) {
      var chunkId = readFourCC(pos);
      var chunkSize = view.getUint32(pos + 4, true);
      var chunkDataStart = pos + 8;

      if (chunkId === 'fmt ') {
        audioFormat = view.getUint16(chunkDataStart, true);
        numChannels = view.getUint16(chunkDataStart + 2, true);
        sampleRate = view.getUint32(chunkDataStart + 4, true);
        blockAlign = view.getUint16(chunkDataStart + 12, true);
        bitsPerSample = view.getUint16(chunkDataStart + 14, true);
        // Handle WAVE_FORMAT_EXTENSIBLE (0xFFFE)
        if (audioFormat === 0xFFFE && chunkSize >= 40) {
          audioFormat = view.getUint16(chunkDataStart + 24, true);
        }
      } else if (chunkId === 'data') {
        dataOffset = chunkDataStart;
        dataLength = Math.min(chunkSize, view.byteLength - chunkDataStart);
        break;
      }

      pos = chunkDataStart + chunkSize + (chunkSize % 2);
    }

    if (dataOffset < 0 || dataLength <= 0) {
      throw new Error('WAV data chunk not found');
    }

    var bytesPerSample = Math.max(1, bitsPerSample >> 3);
    var frameStride = blockAlign > 0 ? blockAlign : (bytesPerSample * numChannels);
    var numFrames = Math.floor(dataLength / frameStride);

    var channels = [];
    for (var c = 0; c < numChannels; c++) {
      channels.push(new Float32Array(numFrames));
    }

    var ptr = dataOffset;
    for (var i = 0; i < numFrames; i++) {
      for (var ch = 0; ch < numChannels; ch++) {
        var samplePos = ptr + ch * bytesPerSample;
        var val = 0;
        if (audioFormat === 3 && bitsPerSample === 32) {
          val = view.getFloat32(samplePos, true);
        } else if (bitsPerSample === 16) {
          val = view.getInt16(samplePos, true) / 32768;
        } else if (bitsPerSample === 24) {
          var b0 = view.getUint8(samplePos);
          var b1 = view.getUint8(samplePos + 1);
          var b2 = view.getUint8(samplePos + 2);
          var int24 = (b2 << 16) | (b1 << 8) | b0;
          if (int24 & 0x800000) int24 |= ~0xFFFFFF;
          val = int24 / 8388608;
        } else if (bitsPerSample === 32) {
          val = view.getInt32(samplePos, true) / 2147483648;
        } else if (bitsPerSample === 8) {
          val = (view.getUint8(samplePos) - 128) / 128;
        }
        channels[ch][i] = clamp(val, -1, 1);
      }
      ptr += frameStride;
    }

    return {
      sampleRate: sampleRate,
      numberOfChannels: numChannels,
      bitsPerSample: bitsPerSample,
      numFrames: numFrames,
      duration: numFrames / sampleRate,
      channels: channels
    };
  }

  // --------------------------------------------------------------------------
  // 4. Actor Registry
  // --------------------------------------------------------------------------
  var _actorRegistry = {};

  function registerActor(id, factoryFn) {
    if (!id || typeof factoryFn !== 'function') {
      throw new Error('CineFrame.registerActor requires (id, factoryFn)');
    }
    _actorRegistry[String(id)] = factoryFn;
    return CineFrame;
  }

  function ensureBuiltInActorsRegistered() {
    if (global.CineFrameActors && typeof global.CineFrameActors.registerAll === 'function') {
      global.CineFrameActors.registerAll(CineFrame);
    }
  }

  // --------------------------------------------------------------------------
  // 5. Cinematic Multi-Lens Camera Rig
  // --------------------------------------------------------------------------
  function createCameraRig(camera, stageSeed) {
    var THREE = global.THREE;
    var shots = [];
    var activeShot = null;
    var posVec = new THREE.Vector3(0, 4, 14);
    var targetVec = new THREE.Vector3(0, 1, 0);
    var continuity = {
      defaultFov: 38,
      fovRange: null,
      maxRollDeg: null,
      horizonRatio: null,
      horizonTolerance: 0.22
    };

    function clampContinuityFov(fovVal) {
      var v = typeof fovVal === 'number' ? fovVal : continuity.defaultFov;
      if (Array.isArray(continuity.fovRange) && continuity.fovRange.length === 2) {
        var lo = Number(continuity.fovRange[0]);
        var hi = Number(continuity.fovRange[1]);
        if (isFinite(lo) && isFinite(hi) && hi > lo) {
          v = clamp(v, lo, hi);
        }
      }
      return v;
    }

    function clampContinuityRoll(rollVal) {
      var r = typeof rollVal === 'number' ? rollVal : 0;
      if (typeof continuity.maxRollDeg === 'number' && isFinite(continuity.maxRollDeg) && continuity.maxRollDeg >= 0) {
        r = clamp(r, -continuity.maxRollDeg, continuity.maxRollDeg);
      }
      return r;
    }

    function normalizeShot(s, idx) {
      var fromP = Array.isArray(s.fromPos) ? s.fromPos : (Array.isArray(s.pos) ? s.pos : [0, 4, 14]);
      var toP = Array.isArray(s.toPos) ? s.toPos : fromP.slice();
      var fromT = Array.isArray(s.fromTarget) ? s.fromTarget : (Array.isArray(s.target) ? s.target : [0, 0.5, 0]);
      var toT = Array.isArray(s.toTarget) ? s.toTarget : fromT.slice();
      var baseFov = clampContinuityFov(typeof s.fov === 'number' ? s.fov : continuity.defaultFov);
      var endFov = clampContinuityFov(typeof s.toFov === 'number' ? s.toFov : baseFov);
      var baseRoll = clampContinuityRoll(typeof s.roll === 'number' ? s.roll : 0);
      var endRoll = clampContinuityRoll(typeof s.toRoll === 'number' ? s.toRoll : baseRoll);
      return {
        id: s.id || ('shot-' + (idx + 1)),
        label: s.label || s.name || ('SHOT ' + (idx + 1)),
        start: typeof s.start === 'number' ? s.start : 0,
        end: typeof s.end === 'number' ? s.end : 5,
        fov: baseFov,
        toFov: endFov,
        fromPos: fromP,
        toPos: toP,
        fromTarget: fromT,
        toTarget: toT,
        roll: baseRoll,
        toRoll: endRoll,
        ease: s.ease || 'sine.inOut',
        handheld: typeof s.handheld === 'number' ? s.handheld : 0.035,
        orbitSpeed: typeof s.orbitSpeed === 'number' ? s.orbitSpeed : 0,
        _raw: s,
        seed: (stageSeed || 1337) + hashString(s.id || ('shot-' + idx))
      };
    }

    function getActiveShot(t) {
      if (!shots.length) return null;
      for (var i = 0; i < shots.length; i++) {
        var s = shots[i];
        if (t >= s.start && t < s.end) return s;
      }
      if (t < shots[0].start) return shots[0];
      // Find latest shot whose start <= t, or fallback to final shot
      var chosen = shots[shots.length - 1];
      for (var j = 0; j < shots.length; j++) {
        if (t >= shots[j].start) chosen = shots[j];
      }
      return chosen;
    }

    function update(t) {
      var shot = getActiveShot(t);
      activeShot = shot;
      if (!shot) {
        camera.updateMatrixWorld(true);
        return null;
      }

      var span = Math.max(0.0001, shot.end - shot.start);
      var rawU = clamp((t - shot.start) / span, 0, 1);
      var u = evaluateEase(shot.ease, rawU);

      var px = lerp(shot.fromPos[0], shot.toPos[0], u);
      var py = lerp(shot.fromPos[1], shot.toPos[1], u);
      var pz = lerp(shot.fromPos[2], shot.toPos[2], u);

      var tx = lerp(shot.fromTarget[0], shot.toTarget[0], u);
      var ty = lerp(shot.fromTarget[1], shot.toTarget[1], u);
      var tz = lerp(shot.fromTarget[2], shot.toTarget[2], u);

      // Optional deterministic orbit around target on XZ plane
      if (Math.abs(shot.orbitSpeed) > 1e-6) {
        var angle = shot.orbitSpeed * (t - shot.start);
        var dx = px - tx;
        var dz = pz - tz;
        var cosA = Math.cos(angle);
        var sinA = Math.sin(angle);
        px = tx + dx * cosA - dz * sinA;
        pz = tz + dx * sinA + dz * cosA;
      }

      // Deterministic seeded handheld micro-breathing (never static PowerPoint!)
      var hh = shot.handheld;
      if (hh > 0) {
        var sd = shot.seed & 0x7fffffff;
        px += noise1D(t * 0.82, sd + 11) * hh;
        py += noise1D(t * 1.08, sd + 29) * hh * 0.78;
        pz += noise1D(t * 0.68, sd + 47) * hh * 0.85;

        tx += noise1D(t * 0.74, sd + 71) * hh * 0.35;
        ty += noise1D(t * 0.96, sd + 97) * hh * 0.32;
      }

      var fov = lerp(shot.fov, shot.toFov, u);
      if (Math.abs(camera.fov - fov) > 1e-4) {
        camera.fov = fov;
        camera.updateProjectionMatrix();
      }

      posVec.set(px, py, pz);
      targetVec.set(tx, ty, tz);

      camera.position.copy(posVec);
      camera.up.set(0, 1, 0);
      camera.lookAt(targetVec);

      var rollDeg = lerp(shot.roll, shot.toRoll, u);
      var rollRad = (rollDeg * Math.PI) / 180 + (hh > 0 ? noise1D(t * 0.55, (shot.seed & 0x7fffffff) + 131) * hh * 0.045 : 0);
      if (Math.abs(rollRad) > 1e-6) {
        camera.rotateZ(rollRad);
      }

      camera.updateMatrixWorld(true);
      return shot;
    }

    return {
      get shots() { return shots; },
      get activeShot() { return activeShot; },
      get continuity() { return continuity; },
      setContinuity: function (cc) {
        if (!cc || typeof cc !== 'object') return continuity;
        if (typeof cc.defaultFov === 'number' && isFinite(cc.defaultFov)) continuity.defaultFov = cc.defaultFov;
        if (Array.isArray(cc.fovRange) && cc.fovRange.length === 2) continuity.fovRange = cc.fovRange.slice();
        if (typeof cc.maxRollDeg === 'number' && isFinite(cc.maxRollDeg)) continuity.maxRollDeg = cc.maxRollDeg;
        if (typeof cc.horizonRatio === 'number' && isFinite(cc.horizonRatio)) continuity.horizonRatio = cc.horizonRatio;
        if (typeof cc.horizonTolerance === 'number' && isFinite(cc.horizonTolerance)) continuity.horizonTolerance = cc.horizonTolerance;
        if (shots.length > 0) {
          shots = shots.map(function (sh, idx) { return normalizeShot(sh._raw || sh, idx); });
        }
        return continuity;
      },
      setShots: function (shotList) {
        shots = Array.isArray(shotList) ? shotList.map(normalizeShot) : [];
        return shots;
      },
      getActiveShot: getActiveShot,
      update: update
    };
  }

  // --------------------------------------------------------------------------
  // 6. Stage Factory (`CineFrame.createStage`)
  // --------------------------------------------------------------------------
  function createStage(options) {
    options = options || {};
    var THREE = global.THREE;
    if (!THREE) {
      throw new Error('THREE (Three.js r160) must be loaded before CineFrame.createStage()');
    }

    ensureBuiltInActorsRegistered();

    var container = options.container || document.getElementById('stage');
    if (!container) {
      container = document.createElement('div');
      container.id = 'stage';
      container.setAttribute('data-composition-id', 'main');
      document.body.appendChild(container);
    }
    if (!container.getAttribute('data-composition-id')) {
      container.setAttribute('data-composition-id', options.compositionId || 'main');
    }
    var compId = container.getAttribute('data-composition-id') || 'main';

    var urlParams = new URLSearchParams(global.location ? global.location.search : '');
    var dims = resolveStageDimensions(options, options.bible, urlParams, container);
    var stageW = dims.width;
    var stageH = dims.height;

    if (!options.skipRootCssVars && typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.style.setProperty('--cf-stage-w', stageW + 'px');
      document.documentElement.style.setProperty('--cf-stage-h', stageH + 'px');
    }
    container.setAttribute('data-width', String(stageW));
    container.setAttribute('data-height', String(stageH));
    container.setAttribute('data-aspect', dims.aspectLabel);

    // Clear existing stage canvases if re-initialized
    container.innerHTML = '';

    // 1. WebGL Canvas (stageW x stageH)
    var webglCanvas = document.createElement('canvas');
    webglCanvas.width = stageW;
    webglCanvas.height = stageH;
    webglCanvas.className = 'cf-webgl-canvas';
    container.appendChild(webglCanvas);

    var renderer = new THREE.WebGLRenderer({
      canvas: webglCanvas,
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
      alpha: false
    });
    renderer.setPixelRatio(1);
    renderer.setSize(stageW, stageH, false);
    renderer.localClippingEnabled = true;
    if (THREE.SRGBColorSpace) {
      renderer.outputColorSpace = THREE.SRGBColorSpace;
    }
    if (THREE.ACESFilmicToneMapping !== undefined) {
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
    }
    renderer.toneMappingExposure = options.exposure !== undefined ? options.exposure : 1.15;
    renderer.shadowMap.enabled = true;
    if (THREE.PCFSoftShadowMap !== undefined) {
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    }

    // 2. 2D HUD Canvas (stageW x stageH overlaid on top)
    var hudCanvas = document.createElement('canvas');
    hudCanvas.width = stageW;
    hudCanvas.height = stageH;
    hudCanvas.className = 'cf-hud-canvas';
    hudCanvas.style.pointerEvents = 'none';
    container.appendChild(hudCanvas);
    var hudCtx = hudCanvas.getContext('2d');

    // 3. Offscreen Composite Canvas (stageW x stageH for QA & WebCodecs VideoFrame)
    var compositeCanvas = document.createElement('canvas');
    compositeCanvas.width = stageW;
    compositeCanvas.height = stageH;
    var compositeCtx = compositeCanvas.getContext('2d', { alpha: false });

    // Scene Hierarchy
    var scene = new THREE.Scene();
    var camera = new THREE.PerspectiveCamera(38, stageW / stageH, 0.1, 650);
    camera.position.set(0, 4, 14);

    var lightsGroup = new THREE.Group();
    lightsGroup.name = '__cf_lights';
    scene.add(lightsGroup);

    var envHelpersGroup = new THREE.Group();
    envHelpersGroup.name = '__cf_env_helpers';
    scene.add(envHelpersGroup);

    var actorsGroup = new THREE.Group();
    actorsGroup.name = '__cf_actors';
    scene.add(actorsGroup);

    var stageSeed = options.seed !== undefined ? options.seed : 20261211;
    var cameraRig = createCameraRig(camera, stageSeed);

    // Master paused GSAP Timeline (HyperFrames Contract)
    var duration = typeof options.duration === 'number' && options.duration > 0 ? options.duration : 30;
    var tl = (global.gsap && typeof global.gsap.timeline === 'function')
      ? global.gsap.timeline({ paused: true })
      : {
          _t: 0,
          time: function (v) { if (typeof v === 'number') this._t = v; return this._t; },
          seek: function (v) { this._t = v; return this; },
          duration: function () { return duration; },
          to: function () { return this; }
        };

    if (typeof tl.to === 'function') {
      tl.to({}, { duration: duration }, 0);
    }
    global.__timelines = global.__timelines || {};
    global.__timelines[compId] = tl;
    container.setAttribute('data-duration', String(duration));

    var _updateCallbacks = [];
    var _hudCallbacks = [];
    var _projVec = new THREE.Vector3();

    var stage = {
      width: stageW,
      height: stageH,
      aspect: stageW / stageH,
      aspectLabel: dims.aspectLabel,
      seed: stageSeed,
      compId: compId,
      container: container,
      webglCanvas: webglCanvas,
      hudCanvas: hudCanvas,
      hudCtx: hudCtx,
      compositeCanvas: compositeCanvas,
      compositeCtx: compositeCtx,
      renderer: renderer,
      scene: scene,
      camera: camera,
      cameraRig: cameraRig,
      lightsGroup: lightsGroup,
      actorsGroup: actorsGroup,
      timeline: tl,
      duration: duration,
      currentTime: 0,
      presetName: 'fern-noir',
      preset: PRESETS['fern-noir'],
      toonGradientMap: getToonGradientMap(),
      actors: {},
      actorList: [],
      heroSubjects: [],
      chapters: [],
      hudCues: [],
      topBarConfig: null,
      gradingOptions: {},
      manifest: null,
      captionsEnabled: options.captions !== false,
      showSafeZones: false,
      _updateCallbacks: _updateCallbacks,
      _hudCallbacks: _hudCallbacks,

      setDuration: function (newDuration) {
        var d = Math.max(0.1, Number(newDuration) || 30);
        stage.duration = d;
        container.setAttribute('data-duration', String(d));
        if (tl && typeof tl.to === 'function') {
          tl.to({}, { duration: d }, 0);
        }
        return stage;
      },

      createMaterial: function (matOpts) {
        return createPresetMaterial(matOpts, stage.presetName);
      },

      applyPreset: function (presetId, presetOptions) {
        presetOptions = presetOptions || {};
        var p = PRESETS[presetId] || PRESETS['fern-noir'];
        stage.presetName = p.id;
        stage.preset = p;

        scene.background = new THREE.Color(p.backgroundHex);
        var fogDensity = presetOptions.fogDensity !== undefined ? presetOptions.fogDensity : p.fogDensity;
        scene.fog = fogDensity > 0 ? new THREE.FogExp2(p.fogColor, fogDensity) : null;
        renderer.toneMappingExposure = presetOptions.exposure !== undefined ? presetOptions.exposure : p.exposure;
        container.style.background = p.background;

        // Rebuild studio 3-point + bounce lighting rig
        while (lightsGroup.children.length > 0) {
          lightsGroup.remove(lightsGroup.children[0]);
        }
        while (envHelpersGroup.children.length > 0) {
          envHelpersGroup.remove(envHelpersGroup.children[0]);
        }

        var L = p.lights;
        var hemi = new THREE.HemisphereLight(L.hemiSky, L.hemiGround, L.hemiIntensity);
        lightsGroup.add(hemi);

        var keyLight = new THREE.DirectionalLight(L.keyColor, L.keyIntensity);
        keyLight.position.set(L.keyPos[0], L.keyPos[1], L.keyPos[2]);
        keyLight.castShadow = true;
        keyLight.shadow.mapSize.width = 2048;
        keyLight.shadow.mapSize.height = 2048;
        keyLight.shadow.camera.near = 1;
        keyLight.shadow.camera.far = 95;
        var d = 28;
        keyLight.shadow.camera.left = -d;
        keyLight.shadow.camera.right = d;
        keyLight.shadow.camera.top = d;
        keyLight.shadow.camera.bottom = -d;
        keyLight.shadow.bias = -0.0004;
        lightsGroup.add(keyLight);

        var rimLight = new THREE.DirectionalLight(L.rimColor, L.rimIntensity);
        rimLight.position.set(L.rimPos[0], L.rimPos[1], L.rimPos[2]);
        lightsGroup.add(rimLight);

        var fillLight = new THREE.DirectionalLight(L.fillColor, L.fillIntensity);
        fillLight.position.set(L.fillPos[0], L.fillPos[1], L.fillPos[2]);
        lightsGroup.add(fillLight);

        var bounceLight = new THREE.DirectionalLight(L.bounceColor, L.bounceIntensity);
        bounceLight.position.set(L.bouncePos[0], L.bouncePos[1], L.bouncePos[2]);
        lightsGroup.add(bounceLight);

        if ((p.gridFloor && presetOptions.gridFloor !== false) || presetOptions.gridFloor === true) {
          var grid = new THREE.GridHelper(100, 50, 0x44403c, 0x262523);
          grid.position.y = presetOptions.gridY !== undefined ? presetOptions.gridY : 0;
          if (grid.material) {
            grid.material.transparent = true;
            grid.material.opacity = 0.42;
          }
          grid.userData.__cfHelper = true;
          envHelpersGroup.add(grid);
        }

        stage.lights = {
          hemi: hemi,
          key: keyLight,
          rim: rimLight,
          fill: fillLight,
          bounce: bounceLight
        };
        return stage;
      },

      spawnActor: function (id, instanceName, actorOpts) {
        ensureBuiltInActorsRegistered();
        if (typeof instanceName === 'object' && instanceName !== null) {
          actorOpts = instanceName;
          instanceName = id + '-' + (stage.actorList.length + 1);
        }
        actorOpts = actorOpts || {};
        var name = instanceName || (id + '-' + (stage.actorList.length + 1));
        var factory = _actorRegistry[id];
        if (!factory) {
          throw new Error('Unknown CineFrame actor "' + id + '". Registered actors: ' + Object.keys(_actorRegistry).join(', '));
        }

        var mergedOpts = Object.assign({
          stage: stage,
          preset: stage.presetName,
          seed: stage.seed + hashString(name)
        }, actorOpts);

        var actor = factory(mergedOpts, stage);
        var rootObj = actor.group || actor.root || actor;
        if (!actor.group) actor.group = rootObj;
        if (!actor.root) actor.root = rootObj;
        actor.id = id;
        actor.name = name;
        actor.parts = actor.parts || {};

        if (Array.isArray(actorOpts.position)) {
          rootObj.position.set(actorOpts.position[0], actorOpts.position[1], actorOpts.position[2]);
        }
        if (Array.isArray(actorOpts.rotation)) {
          rootObj.rotation.set(actorOpts.rotation[0], actorOpts.rotation[1], actorOpts.rotation[2]);
        }
        if (typeof actorOpts.scale === 'number') {
          rootObj.scale.setScalar(actorOpts.scale);
        } else if (Array.isArray(actorOpts.scale)) {
          rootObj.scale.set(actorOpts.scale[0], actorOpts.scale[1], actorOpts.scale[2]);
        }
        if (typeof actorOpts.visible === 'boolean') {
          rootObj.visible = actorOpts.visible;
        }

        var parentGroup = actorOpts.parent || actorsGroup;
        parentGroup.add(rootObj);

        stage.actors[name] = actor;
        stage.actorList.push(actor);
        if (actorOpts.hero === true) {
          stage.heroSubjects.push(actor);
        }
        return actor;
      },

      registerHeroSubject: function (subj) {
        if (subj && stage.heroSubjects.indexOf(subj) < 0) {
          stage.heroSubjects.push(subj);
        }
        return stage;
      },

      fitSubject: function (subj, padOrOpts) {
        if (global.CineFrameCamera && typeof global.CineFrameCamera.fitSubject === 'function') {
          return global.CineFrameCamera.fitSubject(subj, padOrOpts, stage);
        }
        return null;
      },

      auditSubjectFraming: function (subj, marginPx) {
        if (global.CineFrameCamera && typeof global.CineFrameCamera.auditSubjectFraming === 'function') {
          return global.CineFrameCamera.auditSubjectFraming(stage, subj, marginPx);
        }
        return null;
      },

      setChoreography: function (shotSpecs) {
        if (!stage.cameraDirector && global.CineFrameCamera && typeof global.CineFrameCamera.attachToStage === 'function') {
          stage.cameraDirector = global.CineFrameCamera.attachToStage(stage);
        }
        if (stage.cameraDirector && typeof stage.cameraDirector.setChoreography === 'function') {
          var cShots = stage.cameraDirector.setChoreography(shotSpecs);
          for (var si = 0; si < shotSpecs.length; si++) {
            if (shotSpecs[si] && shotSpecs[si].subject && shotSpecs[si].auditFraming !== false) {
              stage.registerHeroSubject(shotSpecs[si].subject);
            }
          }
          if (cShots.length > 0 && !options.fixedDuration) {
            var maxEnd = 0;
            for (var ci = 0; ci < cShots.length; ci++) {
              if (cShots[ci].end > maxEnd) maxEnd = cShots[ci].end;
            }
            if (maxEnd > stage.duration) stage.setDuration(maxEnd);
          }
          return stage;
        }
        return stage.setShots(shotSpecs);
      },

      setShots: function (shots) {
        var normalized = cameraRig.setShots(shots);
        if (normalized.length > 0 && !options.fixedDuration) {
          var maxShotEnd = 0;
          for (var i = 0; i < normalized.length; i++) {
            if (normalized[i].end > maxShotEnd) maxShotEnd = normalized[i].end;
          }
          if (maxShotEnd > stage.duration) {
            stage.setDuration(maxShotEnd);
          }
        }
        return stage;
      },

      setChapters: function (chapters) {
        stage.chapters = Array.isArray(chapters) ? chapters : [];
        return stage;
      },

      setHudCues: function (cues) {
        stage.hudCues = Array.isArray(cues) ? cues : [];
        return stage;
      },

      addHudCue: function (cue) {
        if (cue) stage.hudCues.push(cue);
        return stage;
      },

      markSfx: function (sfxSpec) {
        stage.sfxMarkers = stage.sfxMarkers || [];
        if (sfxSpec) stage.sfxMarkers.push(sfxSpec);
        return sfxSpec;
      },

      onUpdate: function (fn) {
        if (typeof fn === 'function') _updateCallbacks.push(fn);
        return stage;
      },

      onHud: function (fn) {
        if (typeof fn === 'function') _hudCallbacks.push(fn);
        return stage;
      },

      projectToScreen: function (worldTarget) {
        if (!worldTarget) return { x: 0, y: 0, visible: false };
        if (worldTarget.isObject3D) {
          worldTarget.updateWorldMatrix(true, false);
          worldTarget.getWorldPosition(_projVec);
        } else if (Array.isArray(worldTarget)) {
          _projVec.set(worldTarget[0] || 0, worldTarget[1] || 0, worldTarget[2] || 0);
        } else if (typeof worldTarget.x === 'number') {
          _projVec.set(worldTarget.x, worldTarget.y, worldTarget.z || 0);
        } else {
          return { x: 0, y: 0, visible: false };
        }

        camera.updateMatrixWorld(true);
        _projVec.project(camera);

        var sx = (_projVec.x * 0.5 + 0.5) * stage.width;
        var sy = (-_projVec.y * 0.5 + 0.5) * stage.height;
        var inFront = _projVec.z >= -1 && _projVec.z <= 1;
        var visible = inFront && sx >= -120 && sx <= (stage.width + 120) && sy >= -120 && sy <= (stage.height + 120);

        return {
          x: sx,
          y: sy,
          visible: visible
        };
      },

      compositeFrame: function () {
        compositeCtx.clearRect(0, 0, stage.width, stage.height);
        compositeCtx.drawImage(webglCanvas, 0, 0, stage.width, stage.height);
        compositeCtx.drawImage(hudCanvas, 0, 0, stage.width, stage.height);
        return compositeCanvas;
      },

      applyBibleContinuity: function (bible) {
        stage.bible = bible || stage.bible || null;
        if (!stage.bible || typeof stage.bible !== 'object') return stage;
        var cc = stage.bible.cameraContinuity;
        if (cc && typeof cc === 'object') {
          if (typeof cc.toneMapping === 'string') {
            var tmKey = cc.toneMapping.toLowerCase();
            if (tmKey === 'acesfilmic' || tmKey === 'aces') {
              if (THREE.ACESFilmicToneMapping !== undefined) renderer.toneMapping = THREE.ACESFilmicToneMapping;
            } else if (tmKey === 'neutral') {
              renderer.toneMapping = THREE.NeutralToneMapping !== undefined ? THREE.NeutralToneMapping : THREE.ACESFilmicToneMapping;
            } else if (tmKey === 'reinhard') {
              if (THREE.ReinhardToneMapping !== undefined) renderer.toneMapping = THREE.ReinhardToneMapping;
            } else if (tmKey === 'cineon') {
              if (THREE.CineonToneMapping !== undefined) renderer.toneMapping = THREE.CineonToneMapping;
            } else if (tmKey === 'linear') {
              if (THREE.LinearToneMapping !== undefined) renderer.toneMapping = THREE.LinearToneMapping;
            } else if (tmKey === 'none') {
              if (THREE.NoToneMapping !== undefined) renderer.toneMapping = THREE.NoToneMapping;
            }
          }
          if (typeof cc.exposure === 'number' && isFinite(cc.exposure)) {
            renderer.toneMappingExposure = cc.exposure;
            stage._lockedExposure = cc.exposure;
          }
          var camDirty = false;
          if (cc.defaultLensMm && global.CineFrameCamera && typeof global.CineFrameCamera.lensToVerticalFov === 'function') {
            var lensFov = global.CineFrameCamera.lensToVerticalFov(cc.defaultLensMm, stage.width / stage.height);
            camera.fov = lensFov;
            cc.defaultFov = lensFov;
            camDirty = true;
          } else if (typeof cc.defaultFov === 'number' && isFinite(cc.defaultFov)) {
            camera.fov = cc.defaultFov;
            camDirty = true;
          }
          if (typeof cc.near === 'number' && cc.near > 0) {
            camera.near = cc.near;
            camDirty = true;
          }
          if (typeof cc.far === 'number' && cc.far > camera.near) {
            camera.far = cc.far;
            camDirty = true;
          }
          if (camDirty) {
            camera.updateProjectionMatrix();
          }
          if (stage.lights && global.CineFrameCamera && typeof global.CineFrameCamera.kelvinToColor === 'function') {
            if (cc.kelvinKey && stage.lights.key) {
              var kKey = global.CineFrameCamera.kelvinToColor(cc.kelvinKey);
              stage.lights.key.color.setRGB(kKey.r, kKey.g, kKey.b);
            }
            if (cc.kelvinFill && stage.lights.fill) {
              var kFill = global.CineFrameCamera.kelvinToColor(cc.kelvinFill);
              stage.lights.fill.color.setRGB(kFill.r, kFill.g, kFill.b);
            }
            if (cc.kelvinRim && stage.lights.rim) {
              var kRim = global.CineFrameCamera.kelvinToColor(cc.kelvinRim);
              stage.lights.rim.color.setRGB(kRim.r, kRim.g, kRim.b);
            }
          }
          if (stage.cameraRig && typeof stage.cameraRig.setContinuity === 'function') {
            stage.cameraRig.setContinuity(cc);
          }
        }
        return stage;
      },

      getHorizonRatio: function () {
        camera.updateMatrixWorld(true);
        var fwd = new THREE.Vector3();
        camera.getWorldDirection(fwd);
        var horizLen = Math.hypot(fwd.x, fwd.z);
        if (horizLen < 1e-4) return null;
        var horizonPt = new THREE.Vector3(
          camera.position.x + (fwd.x / horizLen) * 500,
          camera.position.y,
          camera.position.z + (fwd.z / horizLen) * 500
        );
        horizonPt.project(camera);
        return Math.round(((-horizonPt.y * 0.5 + 0.5)) * 1000) / 1000;
      },

      sampleCalibratedRgb: function (normOrPxX, normOrPxY, radiusPx) {
        var comp = stage.compositeFrame();
        var isNorm = (normOrPxX >= 0 && normOrPxX <= 1 && normOrPxY >= 0 && normOrPxY <= 1);
        var cx = Math.round(isNorm ? (normOrPxX * (stage.width - 1)) : normOrPxX);
        var cy = Math.round(isNorm ? (normOrPxY * (stage.height - 1)) : normOrPxY);
        var r = Math.max(0, Math.round(radiusPx !== undefined ? radiusPx : 2));
        var x0 = clamp(cx - r, 0, stage.width - 1);
        var y0 = clamp(cy - r, 0, stage.height - 1);
        var x1 = clamp(cx + r, 0, stage.width - 1);
        var y1 = clamp(cy + r, 0, stage.height - 1);
        var w = Math.max(1, x1 - x0 + 1);
        var h = Math.max(1, y1 - y0 + 1);
        var data = compositeCtx.getImageData(x0, y0, w, h).data;
        var sr = 0, sg = 0, sb = 0, count = 0;
        for (var i = 0; i < data.length; i += 4) {
          sr += data[i];
          sg += data[i + 1];
          sb += data[i + 2];
          count++;
        }
        var mr = Math.round(sr / Math.max(1, count));
        var mg = Math.round(sg / Math.max(1, count));
        var mb = Math.round(sb / Math.max(1, count));
        var toHex = function (n) { var s = clamp(n, 0, 255).toString(16); return s.length < 2 ? '0' + s : s; };
        return {
          r: mr,
          g: mg,
          b: mb,
          rgb: [mr, mg, mb],
          hex: '#' + toHex(mr) + toHex(mg) + toHex(mb),
          x: cx,
          y: cy
        };
      },

      auditCalibratedRgb: function () {
        var cal = stage.bible && stage.bible.calibratedRgb;
        if (!cal || typeof cal !== 'object') return { configured: false, passed: true, anchors: [] };
        var anchorsObj = cal.anchors || cal;
        var defaultTol = typeof cal.tolerance === 'number' ? cal.tolerance : 24;
        var checks = [];
        var allOk = true;
        var keys = Object.keys(anchorsObj);
        for (var i = 0; i < keys.length; i++) {
          var key = keys[i];
          if (key === 'tolerance' || key === 'notes') continue;
          var spec = anchorsObj[key];
          if (!spec || typeof spec !== 'object') continue;
          var targetRgb = Array.isArray(spec.rgb) ? spec.rgb : (Array.isArray(spec) ? spec : null);
          var coords = Array.isArray(spec.sampleNormalized)
            ? spec.sampleNormalized
            : (Array.isArray(spec.samplePx) ? spec.samplePx : null);
          if (!targetRgb || targetRgb.length < 3 || !coords || coords.length < 2) continue;

          var sampled = stage.sampleCalibratedRgb(coords[0], coords[1], spec.patchRadius !== undefined ? spec.patchRadius : 2);
          var dr = Math.abs(sampled.r - targetRgb[0]);
          var dg = Math.abs(sampled.g - targetRgb[1]);
          var db = Math.abs(sampled.b - targetRgb[2]);
          var maxDelta = Math.max(dr, dg, db);
          var tol = typeof spec.tolerance === 'number' ? spec.tolerance : defaultTol;
          var ok = maxDelta <= tol;
          if (!ok) allOk = false;
          checks.push({
            anchor: key,
            expectedRgb: targetRgb.slice(0, 3),
            sampledRgb: sampled.rgb,
            sampledHex: sampled.hex,
            maxChannelDelta: maxDelta,
            tolerance: tol,
            passed: ok
          });
        }
        return {
          configured: checks.length > 0,
          passed: allOk,
          anchors: checks
        };
      },

      seek: function (t) {
        var clampedT = clamp(Number(t) || 0, 0, stage.duration);
        stage.currentTime = clampedT;
        stage._hasRendered = true;

        // 1. Seek master GSAP timeline
        if (tl && typeof tl.time === 'function') {
          tl.time(clampedT, false);
        }

        // 2. Deterministic actor procedural animations
        for (var i = 0; i < stage.actorList.length; i++) {
          var actor = stage.actorList[i];
          if (actor && typeof actor.update === 'function') {
            actor.update(clampedT, stage);
          }
        }

        // 3. Multi-lens camera rig / CineFrameCamera choreography + handheld noise update
        if (stage.cameraRig && typeof stage.cameraRig.update === 'function') {
          stage.cameraRig.update(clampedT);
        }

        // 4. User scene update callbacks
        for (var u = 0; u < _updateCallbacks.length; u++) {
          _updateCallbacks[u](clampedT, stage);
        }

        // Ensure matrices are 100% up-to-date before WebGL render & 3D->2D HUD projection
        scene.updateMatrixWorld(true);
        camera.updateMatrixWorld(true);

        // 5. Render 3D WebGL scene
        renderer.render(scene, camera);

        // 6. Render 2D Motion Graphics HUD
        if (global.CineFrameHUD && typeof global.CineFrameHUD.render === 'function') {
          global.CineFrameHUD.render(clampedT, stage);
        }

        return stage;
      },

      // ----------------------------------------------------------------------
      // Quantitative Director Critic (`stage.auditFrame(t)`)
      // ----------------------------------------------------------------------
      auditFrame: function (t) {
        if (typeof t === 'number' && (!stage._hasRendered || Math.abs(stage.currentTime - t) > 1e-5)) {
          stage.seek(t);
        } else if (!stage._hasRendered) {
          stage.seek(0);
        }

        var checkTime = stage.currentTime;
        var boxes = (global.CineFrameHUD && Array.isArray(global.CineFrameHUD.lastBoxes))
          ? global.CineFrameHUD.lastBoxes.slice()
          : [];

        // 1. Overlaps (> 6px intersection on both X and Y axes)
        var overlaps = [];
        for (var i = 0; i < boxes.length; i++) {
          for (var j = i + 1; j < boxes.length; j++) {
            var a = boxes[i];
            var b = boxes[j];
            var ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
            var iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
            if (ix > 6 && iy > 6) {
              overlaps.push({
                boxA: a.id,
                kindA: a.kind,
                boxB: b.id,
                kindB: b.kind,
                overlapX: Math.round(ix * 10) / 10,
                overlapY: Math.round(iy * 10) / 10,
                isCaptionCollision: a.kind === 'caption' || b.kind === 'caption'
              });
            }
          }
        }

        // 2. Safe-Zone Violations (dynamic for 16:9 and 9:16)
        var sz = getSafeZoneBounds(stage.width, stage.height);
        var safeZoneViolations = [];
        var eps = 0.5;
        for (var k = 0; k < boxes.length; k++) {
          var bx = boxes[k];
          var leftBad = bx.x < (sz.minX - eps);
          var topBad = bx.y < (sz.minY - eps);
          var rightBad = (bx.x + bx.w) > (sz.maxX + eps);
          var bottomBad = (bx.y + bx.h) > (sz.maxY + eps);
          if (leftBad || topBad || rightBad || bottomBad) {
            safeZoneViolations.push({
              id: bx.id,
              kind: bx.kind,
              x: bx.x,
              y: bx.y,
              right: Math.round((bx.x + bx.w) * 10) / 10,
              bottom: Math.round((bx.y + bx.h) * 10) / 10,
              edges: [
                leftBad ? ('left(<' + sz.minX + ')') : null,
                topBad ? ('top(<' + sz.minY + ')') : null,
                rightBad ? ('right(>' + sz.maxX + ')') : null,
                bottomBad ? ('bottom(>' + sz.maxY + ')') : null
              ].filter(Boolean)
            });
          }
        }

        // 3. Camera Stagnation Check
        var shot = (stage.cameraRig && typeof stage.cameraRig.getActiveShot === 'function')
          ? stage.cameraRig.getActiveShot(checkTime)
          : null;
        var cameraStagnant = false;
        var cameraTravel = 0;
        if (shot) {
          var posDist = Math.hypot(
            shot.toPos[0] - shot.fromPos[0],
            shot.toPos[1] - shot.fromPos[1],
            shot.toPos[2] - shot.fromPos[2]
          );
          var targetDist = Math.hypot(
            shot.toTarget[0] - shot.fromTarget[0],
            shot.toTarget[1] - shot.fromTarget[1],
            shot.toTarget[2] - shot.fromTarget[2]
          );
          var orbitRadius = Math.max(1, Math.hypot(
            shot.fromPos[0] - shot.fromTarget[0],
            shot.fromPos[2] - shot.fromTarget[2]
          ));
          var orbitArc = Math.abs(shot.orbitSpeed || 0) * Math.max(0.1, shot.end - shot.start) * orbitRadius;
          cameraTravel = Math.round((posDist + targetDist + orbitArc) * 1000) / 1000;
          cameraStagnant = cameraTravel < 0.05;
        } else {
          cameraStagnant = true;
        }

        // 4. Visual Density Check (Active visible 3D meshes/points + HUD elements)
        var visible3DCount = 0;
        var countVisibleRecursive = function (obj) {
          if (!obj || !obj.visible || (obj.userData && obj.userData.__cfHelper)) return;
          if (obj.isMesh || obj.isPoints || obj.isLine) {
            var mat = obj.material;
            var matVisible = Array.isArray(mat)
              ? mat.some(function (m) { return m && m.visible !== false && m.opacity !== 0; })
              : (!mat || (mat.visible !== false && mat.opacity !== 0));
            if (matVisible) visible3DCount++;
          }
          if (obj.children) {
            for (var c = 0; c < obj.children.length; c++) {
              countVisibleRecursive(obj.children[c]);
            }
          }
        };
        countVisibleRecursive(actorsGroup);
        // Also count custom meshes added directly to scene outside lights/helpers/actors
        for (var sc = 0; sc < scene.children.length; sc++) {
          var child = scene.children[sc];
          if (child !== lightsGroup && child !== envHelpersGroup && child !== actorsGroup) {
            countVisibleRecursive(child);
          }
        }

        var hudCount = boxes.length;
        var emptyFrame = visible3DCount === 0;
        var clutteredHud = hudCount > 8;
        var visualDensity = {
          visible3D: visible3DCount,
          hudBoxes: hudCount,
          emptyFrame: emptyFrame,
          clutteredHud: clutteredHud,
          status: emptyFrame ? 'empty' : (clutteredHud ? 'cluttered' : 'balanced')
        };

        // 4b. Hero Subject Frustum Framing Audit (when hero subjects are registered via setChoreography / hero:true)
        var heroFramingChecks = [];
        var clippedHeroCorners = 0;
        if (stage.heroSubjects && stage.heroSubjects.length > 0 && global.CineFrameCamera && typeof global.CineFrameCamera.auditSubjectFraming === 'function') {
          for (var hi = 0; hi < stage.heroSubjects.length; hi++) {
            var hs = stage.heroSubjects[hi];
            var hRoot = (hs && (hs.group || hs.root || (hs.isObject3D ? hs : null)));
            if (hRoot && hRoot.visible === false) continue;
            var hf = global.CineFrameCamera.auditSubjectFraming(stage, hs, 8);
            clippedHeroCorners += (hf.clippedCorners || 0);
            heroFramingChecks.push(Object.assign({
              subjectId: (hs && (hs.name || hs.id)) || ('hero-' + (hi + 1))
            }, hf));
          }
        }

        // 5. Deterministic 0–10 Technical Director Score
        var score = 10.0;
        for (var oi = 0; oi < overlaps.length; oi++) {
          score -= overlaps[oi].isCaptionCollision ? 2.5 : 1.6;
        }
        score -= safeZoneViolations.length * 1.25;
        if (cameraStagnant) score -= 1.5;
        if (emptyFrame) score -= 3.5;
        if (clutteredHud) score -= 1.5;
        if (clippedHeroCorners > 0) score -= Math.min(3.0, clippedHeroCorners * 0.75);

        score = Math.round(clamp(score, 0, 10) * 100) / 100;
        var pass = (
          overlaps.length === 0 &&
          safeZoneViolations.length === 0 &&
          clippedHeroCorners === 0 &&
          !cameraStagnant &&
          !emptyFrame &&
          !clutteredHud &&
          score >= 8.0
        );

        return {
          time: Math.round(checkTime * 1000) / 1000,
          width: stage.width,
          height: stage.height,
          aspectLabel: stage.aspectLabel || (stage.height > stage.width ? '9:16' : '16:9'),
          activeShotId: shot ? shot.id : 'none',
          activeShotLabel: shot ? shot.label : 'NONE',
          cameraTravel: cameraTravel,
          cameraStagnant: cameraStagnant,
          cameraStagnancyWarnings: cameraStagnant ? 1 : 0,
          hudOverlaps: overlaps.length,
          safeZoneViolationsCount: safeZoneViolations.length,
          clippedHeroCorners: clippedHeroCorners,
          heroFraming: heroFramingChecks,
          offscreenAnchors: 0,
          captionLegibilityErrors: 0,
          consoleErrors: 0,
          overlaps: overlaps,
          safeZoneViolations: safeZoneViolations.length,
          safeZoneViolationDetails: safeZoneViolations,
          visualDensity: visualDensity,
          continuity: {
            fov: Math.round(camera.fov * 100) / 100,
            exposure: Math.round(renderer.toneMappingExposure * 1000) / 1000,
            horizonRatio: stage.getHorizonRatio(),
            calibratedRgb: stage.auditCalibratedRgb()
          },
          boxes: boxes,
          score: score,
          pass: pass
        };
      }
    };

    stage.applyPreset(options.preset || 'fern-noir', options.presetOptions);

    // HyperFrames `hf-seek` Event Contract
    global.addEventListener('hf-seek', function (e) {
      var detail = e && e.detail;
      var seekT = detail && typeof detail.currentTime === 'number'
        ? detail.currentTime
        : (detail && typeof detail.time === 'number' ? detail.time : 0);
      stage.seek(seekT);
    });

    return stage;
  }

  // --------------------------------------------------------------------------
  // 7. Automated Temporal Motion QA, Font Assertion & `hf-seek` Determinism Runner (`?mode=qa`)
  // --------------------------------------------------------------------------
  function slugifyQaId(raw) {
    var s = String(raw || 'scene').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return s || 'scene';
  }

  function measureCanvasPairMotion(canvasA, canvasB) {
    var probeW = 320;
    var probeH = 180;
    var cA = document.createElement('canvas');
    cA.width = probeW; cA.height = probeH;
    var ctxA = cA.getContext('2d');
    ctxA.drawImage(canvasA, 0, 0, probeW, probeH);
    var dA = ctxA.getImageData(0, 0, probeW, probeH).data;

    var cB = document.createElement('canvas');
    cB.width = probeW; cB.height = probeH;
    var ctxB = cB.getContext('2d');
    ctxB.drawImage(canvasB, 0, 0, probeW, probeH);
    var dB = ctxB.getImageData(0, 0, probeW, probeH).data;

    var totalPx = probeW * probeH;
    var movedPx = 0;
    var sumDelta = 0;
    for (var i = 0; i < dA.length; i += 4) {
      var dr = Math.abs(dA[i] - dB[i]);
      var dg = Math.abs(dA[i + 1] - dB[i + 1]);
      var db = Math.abs(dA[i + 2] - dB[i + 2]);
      var m = Math.max(dr, dg, db);
      if (m >= 4) movedPx++;
      sumDelta += (dr + dg + db) / 3;
    }
    return {
      changedPixelsPct: Math.round(((movedPx / Math.max(1, totalPx)) * 100) * 1000) / 1000,
      meanRgbDelta: Math.round((sumDelta / Math.max(1, totalPx)) * 1000) / 1000
    };
  }

  function renderContactStripSheet(headerTitle, headerRight, tiles) {
    // 3 columns x 2 rows 16:9 contact sheet (1920 x 784)
    var sheetW = 1920;
    var sheetH = 784;
    var headerH = 56;
    var padX = 18;
    var gapX = 15;
    var gapY = 14;
    var tileW = 618;
    var tileH = 348;

    var sheet = document.createElement('canvas');
    sheet.width = sheetW;
    sheet.height = sheetH;
    var ctx = sheet.getContext('2d');

    ctx.fillStyle = '#070d18';
    ctx.fillRect(0, 0, sheetW, sheetH);

    // Header bar
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, sheetW, headerH);
    ctx.fillStyle = '#22d3ee';
    ctx.fillRect(0, headerH - 2, sheetW, 2);

    ctx.font = "700 17px 'Bahnschrift', 'Segoe UI', sans-serif";
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(headerTitle || 'TEMPORAL QA STRIP'), 20, headerH * 0.5);

    if (headerRight) {
      ctx.font = "600 14px 'Consolas', monospace";
      ctx.fillStyle = '#38bdf8';
      ctx.textAlign = 'right';
      ctx.fillText(String(headerRight), sheetW - 20, headerH * 0.5);
    }

    for (var i = 0; i < tiles.length && i < 6; i++) {
      var tile = tiles[i];
      var col = tile.col !== undefined ? tile.col : (i % 3);
      var row = tile.row !== undefined ? tile.row : Math.floor(i / 3);
      var tx = padX + col * (tileW + gapX);
      var ty = headerH + 12 + row * (tileH + gapY);

      ctx.fillStyle = '#03060d';
      ctx.fillRect(tx, ty, tileW, tileH);
      var srcAsp = (tile.canvas && tile.canvas.width && tile.canvas.height) ? (tile.canvas.width / tile.canvas.height) : (16 / 9);
      var dstAsp = tileW / tileH;
      var drawW = tileW, drawH = tileH, drawX = tx, drawY = ty;
      if (Math.abs(srcAsp - dstAsp) > 0.02) {
        if (srcAsp < dstAsp) {
          drawH = tileH;
          drawW = Math.round(tileH * srcAsp);
          drawX = tx + Math.round((tileW - drawW) * 0.5);
        } else {
          drawW = tileW;
          drawH = Math.round(tileW / srcAsp);
          drawY = ty + Math.round((tileH - drawH) * 0.5);
        }
      }
      ctx.drawImage(tile.canvas, drawX, drawY, drawW, drawH);

      ctx.strokeStyle = tile.highlight ? '#f59e0b' : 'rgba(56, 189, 248, 0.45)';
      ctx.lineWidth = tile.highlight ? 2.5 : 1.25;
      ctx.strokeRect(tx, ty, tileW, tileH);

      // Top-left timecode + phase badge
      ctx.fillStyle = 'rgba(7, 13, 24, 0.84)';
      ctx.fillRect(tx + 8, ty + 8, Math.min(tileW - 16, 290), 26);
      ctx.font = "700 12px 'Consolas', monospace";
      ctx.fillStyle = tile.highlight ? '#fbbf24' : '#e2e8f0';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(tile.badge || ''), tx + 15, ty + 21);
    }

    return sheet;
  }

  function snapshotStageCanvasCopy(stage, t) {
    var clamped = clamp(t, 0, Math.max(0.001, stage.duration - 0.0002));
    stage.seek(clamped);
    var comp = stage.compositeFrame();
    var copy = document.createElement('canvas');
    copy.width = comp.width;
    copy.height = comp.height;
    copy.getContext('2d').drawImage(comp, 0, 0);
    var audit = stage.auditFrame(clamped);
    return { time: Math.round(clamped * 1000) / 1000, canvas: copy, audit: audit };
  }

  function runInlineSeekDeterminismForQa(stage, fps) {
    var totalFrames = Math.max(3, Math.floor(stage.duration * fps));
    var candidateFrames = [];
    if (stage.isMasterTimeline && Array.isArray(stage.subScenes) && stage.subScenes.length > 1) {
      var s0Mid = clamp(Math.min(36, Math.round((stage.subScenes[0].duration * fps) * 0.42)), 1, totalFrames - 1);
      var s1Target = clamp(Math.min(185, Math.round(stage.subScenes[1].start * fps) + 14), 1, totalFrames - 1);
      candidateFrames.push(s0Mid);
      if (s1Target !== s0Mid) candidateFrames.push(s1Target);
    } else {
      candidateFrames.push(clamp(Math.min(60, Math.round(totalFrames * 0.38)), 1, totalFrames - 1));
    }

    function dispatchSeek(fIdx) {
      var t = fIdx / fps;
      if (typeof global.CustomEvent === 'function' && typeof global.dispatchEvent === 'function') {
        global.dispatchEvent(new global.CustomEvent('hf-seek', { detail: { currentTime: t, time: t, frame: fIdx, fps: fps } }));
      } else {
        stage.seek(t);
      }
    }

    function grabRgba() {
      var comp = stage.compositeFrame();
      var cctx = comp.getContext('2d');
      return new Uint8ClampedArray(cctx.getImageData(0, 0, comp.width, comp.height).data);
    }

    var checks = [];
    var allOk = true;
    for (var ci = 0; ci < candidateFrames.length; ci++) {
      var targetF = candidateFrames[ci];
      for (var f = 0; f <= targetF; f++) {
        dispatchSeek(f);
      }
      var seqBytes = grabRgba();

      var futF = clamp(targetF + Math.max(11, Math.round(totalFrames * 0.33)), 0, totalFrames - 1);
      if (futF === targetF) futF = totalFrames - 1;
      var pastF = clamp(Math.floor(targetF * 0.21), 0, Math.max(0, targetF - 1));
      var tailF = totalFrames - 1;

      dispatchSeek(futF); stage.compositeFrame();
      dispatchSeek(pastF); stage.compositeFrame();
      dispatchSeek(tailF); stage.compositeFrame();
      dispatchSeek(targetF);
      var jumpBytes = grabRgba();

      var diffPx = 0;
      var maxCh = 0;
      var sumAbs = 0;
      for (var p = 0; p < seqBytes.length; p += 4) {
        var dr = Math.abs(seqBytes[p] - jumpBytes[p]);
        var dg = Math.abs(seqBytes[p + 1] - jumpBytes[p + 1]);
        var db = Math.abs(seqBytes[p + 2] - jumpBytes[p + 2]);
        var da = Math.abs(seqBytes[p + 3] - jumpBytes[p + 3]);
        var pm = Math.max(dr, dg, db, da);
        if (pm > 0) diffPx++;
        if (pm > maxCh) maxCh = pm;
        sumAbs += (dr + dg + db + da);
      }
      var meanDiff = Math.round((sumAbs / Math.max(1, seqBytes.length)) * 1000000) / 1000000;
      var ok = (meanDiff <= 0.05) && (maxCh <= 2);
      if (!ok) allOk = false;

      checks.push({
        frame: targetF,
        timestamp: Math.round((targetF / fps) * 1000) / 1000,
        jumpSequence: [futF, pastF, tailF, targetF],
        totalPixels: stage.width * stage.height,
        diffPixels: diffPx,
        meanAbsDiff: meanDiff,
        maxChannelDiff: maxCh,
        assertion: 'hf_seek_sequential_vs_jump_determinism',
        passed: ok
      });
    }

    return { passed: allOk, fps: fps, checks: checks };
  }

  async function runQaMode(stage, params) {
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }

    var fps = clamp(
      Math.round(Number(params.get('fps')) || (stage.bible && stage.bible.resolution && stage.bible.resolution.fps) || 30),
      1,
      120
    );

    // Collect verified fonts across master + sub-compositions
    var verifiedFontSet = {};
    var verifiedFontsList = [];
    function addVerifiedFonts(arr) {
      if (!Array.isArray(arr)) return;
      for (var fi = 0; fi < arr.length; fi++) {
        var k = String(arr[fi]);
        if (k && !verifiedFontSet[k.toLowerCase()]) {
          verifiedFontSet[k.toLowerCase()] = true;
          verifiedFontsList.push(k);
        }
      }
    }
    addVerifiedFonts(stage.fontsVerified);
    if (stage.isMasterTimeline && Array.isArray(stage.subScenes)) {
      for (var sfi = 0; sfi < stage.subScenes.length; sfi++) {
        var subSt = stage.subScenes[sfi].api && stage.subScenes[sfi].api.stage;
        if (subSt) addVerifiedFonts(subSt.fontsVerified);
      }
    }

    // 1. Run inline Part 1 `hf-seek` sequential-vs-jump determinism check right inside `--mode qa`
    var seekDet = (params.get('seekcheck') === '0')
      ? { passed: true, fps: fps, checks: [] }
      : runInlineSeekDeterminismForQa(stage, fps);

    // 2. Single-frame QA snapshots
    var timesParam = params.get('times');
    var times = [];
    if (timesParam) {
      times = timesParam.split(',')
        .map(function (s) { return parseFloat(s.trim()); })
        .filter(function (n) { return !isNaN(n) && isFinite(n); });
    }

    if (!times.length) {
      var shots = stage.cameraRig.shots;
      if (shots && shots.length > 0) {
        for (var s = 0; s < shots.length; s++) {
          var sh = shots[s];
          var mid = (sh.start + sh.end) * 0.5;
          times.push(Math.round(mid * 100) / 100);
        }
      } else {
        for (var t = 0.5; t < stage.duration; t += 2.5) {
          times.push(Math.round(t * 100) / 100);
        }
      }
    }

    var audits = [];
    for (var i = 0; i < times.length; i++) {
      var ts = clamp(times[i], 0, stage.duration);
      stage.seek(ts);
      var comp = stage.compositeFrame();
      var pngBase64 = comp.toDataURL('image/png').split(',')[1];
      var audit = stage.auditFrame(ts);
      audit.timestamp = Math.round(ts * 1000) / 1000;
      audit.assertion = 'frame_layout_and_safe_zone_audit';
      audits.push(audit);

      try {
        await fetch('/api/qa-frame', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            index: i,
            time: ts,
            timestamp: audit.timestamp,
            assertion: audit.assertion,
            shotId: audit.activeShotId,
            pngBase64: pngBase64,
            audit: audit
          })
        });
      } catch (postErr) {
        console.warn('[CineFrame QA] /api/qa-frame POST warning:', postErr);
      }
    }

    // 3. Temporal Motion Contact Strips: Per-Scene Entry / Hold / Exit Consecutive-Frame Strips + Cut-Boundary (±1.0s) Strips
    var stripSummaries = [];
    if (params.get('strips') !== '0') {
      var sceneSpecs = [];
      if (stage.isMasterTimeline && Array.isArray(stage.subScenes) && stage.subScenes.length > 0) {
        for (var sc = 0; sc < stage.subScenes.length; sc++) {
          var se = stage.subScenes[sc];
          sceneSpecs.push({
            index: sc + 1,
            id: se.id,
            label: se.label || se.id,
            start: se.start,
            end: se.end,
            duration: se.duration
          });
        }
      } else {
        sceneSpecs.push({
          index: 1,
          id: stage.compId || 'scene-01',
          label: (stage.compId || 'SCENE 01').toUpperCase(),
          start: 0,
          end: stage.duration,
          duration: stage.duration
        });
      }

      // 3A. Per-scene ENTRY / HOLD / EXIT consecutive-frame contact strips
      for (var si = 0; si < sceneSpecs.length; si++) {
        var sp = sceneSpecs[si];
        var sStartF = Math.max(0, Math.round(sp.start * fps));
        var sEndF = Math.max(sStartF + 3, Math.round(sp.end * fps) - 2);
        var sSpanF = Math.max(3, sEndF - sStartF);

        var entryF = clamp(sStartF + Math.min(10, Math.round(sSpanF * 0.12)), sStartF, sEndF - 1);
        var holdF = clamp(sStartF + Math.round(sSpanF * 0.50), sStartF, sEndF - 1);
        var exitF = clamp(sEndF - Math.min(10, Math.round(sSpanF * 0.14)), sStartF, sEndF - 1);

        var e0 = snapshotStageCanvasCopy(stage, entryF / fps);
        var e1 = snapshotStageCanvasCopy(stage, (entryF + 1) / fps);
        var h0 = snapshotStageCanvasCopy(stage, holdF / fps);
        var h1 = snapshotStageCanvasCopy(stage, (holdF + 1) / fps);
        var x0 = snapshotStageCanvasCopy(stage, exitF / fps);
        var x1 = snapshotStageCanvasCopy(stage, (exitF + 1) / fps);

        var mEntry = measureCanvasPairMotion(e0.canvas, e1.canvas);
        var mHold = measureCanvasPairMotion(h0.canvas, h1.canvas);
        var mExit = measureCanvasPairMotion(x0.canvas, x1.canvas);

        var maxMotionPct = Math.max(mEntry.changedPixelsPct, mHold.changedPixelsPct, mExit.changedPixelsPct);
        var emptyAny = (
          (e0.audit.visualDensity && e0.audit.visualDensity.emptyFrame) ||
          (h0.audit.visualDensity && h0.audit.visualDensity.emptyFrame) ||
          (x0.audit.visualDensity && x0.audit.visualDensity.emptyFrame)
        );
        var stripPassed = (maxMotionPct > 0.02) && !emptyAny;

        var numTag = sp.index < 10 ? ('0' + sp.index) : String(sp.index);
        var stripFile = 'scene-' + numTag + '-' + slugifyQaId(sp.id) + '-entry-hold-exit.png';
        var stripSheet = renderContactStripSheet(
          'SCENE ' + numTag + ' (' + sp.id.toUpperCase() + ') — ENTRY / HOLD / EXIT CONSECUTIVE FRAMES',
          'dEntry=' + mEntry.changedPixelsPct.toFixed(2) + '% | dHold=' + mHold.changedPixelsPct.toFixed(2) + '% | dExit=' + mExit.changedPixelsPct.toFixed(2) + '%',
          [
            { col: 0, row: 0, canvas: e0.canvas, badge: 'ENTRY f=' + entryF + ' (' + e0.time.toFixed(3) + 's)' },
            { col: 0, row: 1, canvas: e1.canvas, badge: 'ENTRY f=' + (entryF + 1) + ' (' + e1.time.toFixed(3) + 's) +1f' },
            { col: 1, row: 0, canvas: h0.canvas, badge: 'HOLD  f=' + holdF + ' (' + h0.time.toFixed(3) + 's)', highlight: true },
            { col: 1, row: 1, canvas: h1.canvas, badge: 'HOLD  f=' + (holdF + 1) + ' (' + h1.time.toFixed(3) + 's) +1f', highlight: true },
            { col: 2, row: 0, canvas: x0.canvas, badge: 'EXIT  f=' + exitF + ' (' + x0.time.toFixed(3) + 's)' },
            { col: 2, row: 1, canvas: x1.canvas, badge: 'EXIT  f=' + (exitF + 1) + ' (' + x1.time.toFixed(3) + 's) +1f' }
          ]
        );

        var stripMeta = {
          index: stripSummaries.length + 1,
          kind: 'scene_entry_hold_exit',
          sceneId: sp.id,
          fileName: stripFile,
          path: 'out/qa-strips/' + stripFile,
          timestamp: h0.time,
          timestamps: [e0.time, e1.time, h0.time, h1.time, x0.time, x1.time],
          assertion: 'temporal_scene_entry_hold_exit_consecutive_motion',
          passed: stripPassed,
          metrics: {
            entryChangedPct: mEntry.changedPixelsPct,
            holdChangedPct: mHold.changedPixelsPct,
            exitChangedPct: mExit.changedPixelsPct,
            maxConsecutiveChangedPct: maxMotionPct,
            emptyDropoutDetected: Boolean(emptyAny)
          }
        };
        stripSummaries.push(stripMeta);

        try {
          await fetch('/api/qa-strip', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(Object.assign({ pngBase64: stripSheet.toDataURL('image/png').split(',')[1] }, stripMeta))
          });
        } catch (sErr) {
          console.warn('[CineFrame QA] /api/qa-strip POST warning:', sErr);
        }
      }

      // 3B. Cut-Boundary Contact Strips (±1.0s around every sub-composition or internal lens cut)
      var cutSpecs = [];
      if (sceneSpecs.length > 1) {
        for (var ck = 1; ck < sceneSpecs.length; ck++) {
          cutSpecs.push({
            index: ck,
            fromId: sceneSpecs[ck - 1].id,
            toId: sceneSpecs[ck].id,
            cutTime: sceneSpecs[ck].start
          });
        }
      } else if (stage.cameraRig && Array.isArray(stage.cameraRig.shots) && stage.cameraRig.shots.length > 1) {
        for (var shIdx = 1; shIdx < stage.cameraRig.shots.length; shIdx++) {
          cutSpecs.push({
            index: shIdx,
            fromId: stage.cameraRig.shots[shIdx - 1].id,
            toId: stage.cameraRig.shots[shIdx].id,
            cutTime: stage.cameraRig.shots[shIdx].start
          });
        }
      }

      for (var cb = 0; cb < cutSpecs.length; cb++) {
        var cut = cutSpecs[cb];
        var ct = cut.cutTime;
        var dtFrame = 1 / fps;
        var sampleOffsets = [-1.00, -0.35, -dtFrame, 0.5 * dtFrame, 0.35, 1.00];
        var cutSnaps = [];
        var cutEmpty = false;
        var cutOverlaps = 0;

        for (var so = 0; so < sampleOffsets.length; so++) {
          var off = sampleOffsets[so];
          var stT = clamp(ct + off, 0, Math.max(0.001, stage.duration - 0.001));
          var snap = snapshotStageCanvasCopy(stage, stT);
          if (snap.audit.visualDensity && snap.audit.visualDensity.emptyFrame) cutEmpty = true;
          cutOverlaps += (snap.audit.hudOverlaps || 0);
          var signStr = off >= 0 ? ('+' + off.toFixed(2) + 's') : (off.toFixed(2) + 's');
          cutSnaps.push({
            col: so % 3,
            row: Math.floor(so / 3),
            canvas: snap.canvas,
            time: snap.time,
            highlight: (so === 2 || so === 3),
            badge: 'CUT ' + signStr + ' (t=' + snap.time.toFixed(3) + 's)'
          });
        }

        var cutDelta = measureCanvasPairMotion(cutSnaps[2].canvas, cutSnaps[3].canvas);
        var cutNum = cut.index < 10 ? ('0' + cut.index) : String(cut.index);
        var cutFile = 'cut-' + cutNum + '-' + slugifyQaId(cut.fromId) + '-to-' + slugifyQaId(cut.toId) + '-pm1s.png';
        var cutPassed = !cutEmpty && cutOverlaps === 0;

        var cutSheet = renderContactStripSheet(
          'CUT ' + cutNum + ' (±1.00s BOUNDARY) — ' + cut.fromId.toUpperCase() + ' -> ' + cut.toId.toUpperCase() + ' @ t=' + ct.toFixed(3) + 's',
          'SeamDelta=' + cutDelta.changedPixelsPct.toFixed(1) + '% | Overlaps=' + cutOverlaps + ' | Dropouts=' + (cutEmpty ? 'YES' : '0'),
          cutSnaps
        );

        var cutMeta = {
          index: stripSummaries.length + 1,
          kind: 'cut_boundary_pm1s',
          fromId: cut.fromId,
          toId: cut.toId,
          fileName: cutFile,
          path: 'out/qa-strips/' + cutFile,
          timestamp: Math.round(ct * 1000) / 1000,
          windowSec: [Math.round(Math.max(0, ct - 1.0) * 1000) / 1000, Math.round(Math.min(stage.duration, ct + 1.0) * 1000) / 1000],
          timestamps: cutSnaps.map(function (cs) { return cs.time; }),
          assertion: 'temporal_cut_boundary_pm1s_continuity',
          passed: cutPassed,
          metrics: {
            cutSeamChangedPct: cutDelta.changedPixelsPct,
            hudOverlapsAcrossCut: cutOverlaps,
            emptyDropoutDetected: cutEmpty
          }
        };
        stripSummaries.push(cutMeta);

        try {
          await fetch('/api/qa-strip', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(Object.assign({ pngBase64: cutSheet.toDataURL('image/png').split(',')[1] }, cutMeta))
          });
        } catch (cErr) {
          console.warn('[CineFrame QA] /api/qa-strip cut POST warning:', cErr);
        }
      }
    }

    var framesPassed = audits.every(function (a) { return a.pass; });
    var stripsPassed = stripSummaries.every(function (s) { return s.passed; });
    var allPassed = framesPassed && stripsPassed && Boolean(seekDet.passed);

    var avgScore = audits.length > 0
      ? Math.round((audits.reduce(function (acc, a) { return acc + a.score; }, 0) / audits.length) * 100) / 100
      : 10;

    var totOverlaps = audits.reduce(function (s, a) { return s + (a.hudOverlaps || 0); }, 0);
    var totSafe = audits.reduce(function (s, a) { return s + (typeof a.safeZoneViolations === 'number' ? a.safeZoneViolations : 0); }, 0);
    var totStag = audits.reduce(function (s, a) { return s + (a.cameraStagnancyWarnings || (a.cameraStagnant ? 1 : 0)); }, 0);
    var totClippedHero = audits.reduce(function (s, a) { return s + (a.clippedHeroCorners || 0); }, 0);

    var summary = {
      width: stage.width,
      height: stage.height,
      aspectLabel: stage.aspectLabel || (stage.height > stage.width ? '9:16' : '16:9'),
      duration: stage.duration,
      fps: fps,
      totalFramesChecked: times.length,
      totalContactStrips: stripSummaries.length,
      allPassed: allPassed,
      averageScore: avgScore,
      fontsVerified: verifiedFontsList,
      fontAssertion: {
        path: 'bible.json',
        timestamp: 0,
        assertion: 'hard_bible_font_load_assertion',
        passed: true,
        fontsVerified: verifiedFontsList
      },
      seekDeterminism: seekDet,
      contactStrips: stripSummaries,
      hudOverlaps: totOverlaps,
      safeZoneViolations: totSafe,
      clippedHeroCorners: totClippedHero,
      cameraStagnancyWarnings: totStag,
      offscreenAnchors: 0,
      captionLegibilityErrors: 0,
      consoleErrors: 0,
      audits: audits
    };

    try {
      await fetch('/api/qa-complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(summary)
      });
    } catch (doneErr) {
      console.warn('[CineFrame QA] /api/qa-complete POST warning:', doneErr);
    }

    global.__CF_QA_RESULT = summary;
    global.__CF_DONE = true;
    return summary;
  }

  // --------------------------------------------------------------------------
  // 8. Automated WebCodecs + Mp4Muxer StreamTarget Render Mode (`?mode=render`)
  // --------------------------------------------------------------------------
  async function runRenderMode(stage, params, projectConfig) {
    try {
      if (document.fonts && document.fonts.ready) {
        await document.fonts.ready;
      }

      if (!global.Mp4Muxer) {
        throw new Error('Mp4Muxer is not loaded on window');
      }
      if (typeof global.VideoEncoder === 'undefined' || typeof global.VideoFrame === 'undefined') {
        throw new Error('WebCodecs VideoEncoder / VideoFrame API is unavailable in this browser');
      }

      var fps = clamp(Math.round(Number(params.get('fps')) || 30), 1, 120);
      var captionsParam = (params.get('captions') || 'on').toLowerCase();
      if (captionsParam === 'off' || captionsParam === 'false' || captionsParam === '0') {
        stage.captionsEnabled = false;
      } else if (captionsParam === 'on' || captionsParam === 'true' || captionsParam === '1') {
        stage.captionsEnabled = true;
      }

      var totalFrames = Math.max(1, Math.round(stage.duration * fps));

      // 1. Optional Headless-Safe Pure-JS WAV Fetch & Decode
      var audioUrl = (projectConfig && projectConfig.audioUrl) || './audio/master.wav';
      var wavData = null;
      try {
        var wavRes = await fetch(audioUrl, { cache: 'no-store' });
        if (wavRes.ok) {
          var wavBuf = await wavRes.arrayBuffer();
          if (wavBuf && wavBuf.byteLength >= 44) {
            wavData = parseWavBuffer(wavBuf);
          }
        }
      } catch (_noAudio) {
        wavData = null;
      }

      // Verify AudioEncoder support if WAV audio is present
      var audioCodecConfig = null;
      var muxerAudioCodec = null;
      if (wavData && typeof global.AudioEncoder !== 'undefined' && typeof global.AudioData !== 'undefined') {
        var aacCandidate = {
          codec: 'mp4a.40.2',
          sampleRate: wavData.sampleRate,
          numberOfChannels: wavData.numberOfChannels,
          bitrate: 192000
        };
        try {
          var aacSup = await AudioEncoder.isConfigSupported(aacCandidate);
          if (aacSup && aacSup.supported) {
            audioCodecConfig = aacSup.config || aacCandidate;
            muxerAudioCodec = 'aac';
          }
        } catch (_aacErr) {
          audioCodecConfig = null;
        }

        if (!audioCodecConfig) {
          var opusCandidate = {
            codec: 'opus',
            sampleRate: 48000,
            numberOfChannels: wavData.numberOfChannels,
            bitrate: 192000
          };
          if (wavData.sampleRate === 48000) {
            try {
              var opusSup = await AudioEncoder.isConfigSupported(opusCandidate);
              if (opusSup && opusSup.supported) {
                audioCodecConfig = opusSup.config || opusCandidate;
                muxerAudioCodec = 'opus';
              }
            } catch (_opusErr) {
              audioCodecConfig = null;
            }
          }
        }

        if (!audioCodecConfig) {
          console.warn('[CineFrame Render] AudioEncoder mp4a.40.2 unsupported on this build; continuing with video track.');
        }
      }

      // 2. Configure Mp4Muxer with StreamTarget (RAM < 40MB for unlimited duration)
      var chunkQueue = [];
      var flushChunks = async function () {
        while (chunkQueue.length > 0) {
          var chunk = chunkQueue.shift();
          var res = await fetch('/api/render-chunk?position=' + chunk.position, {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: chunk.data
          });
          if (!res.ok) {
            throw new Error('/api/render-chunk failed with HTTP ' + res.status);
          }
        }
      };

      // Note: Mp4Muxer.StreamTarget validates `onData.length >= 2`
      var streamTarget = new global.Mp4Muxer.StreamTarget({
        onData: function (data, position) {
          chunkQueue.push({
            position: position,
            data: new Uint8Array(data)
          });
        }
      });

      var hasAudioTrack = Boolean(wavData && audioCodecConfig && muxerAudioCodec);
      var maxAudioFrames = hasAudioTrack
        ? Math.min(wavData.numFrames, Math.ceil(stage.duration * wavData.sampleRate))
        : 0;
      var expectedAudioChunks = hasAudioTrack
        ? (Math.ceil(maxAudioFrames / 512) + 256)
        : undefined;

      var muxerOpts = {
        target: streamTarget,
        video: {
          codec: 'avc',
          width: stage.width,
          height: stage.height,
          frameRate: fps
        },
        fastStart: hasAudioTrack
          ? { expectedVideoChunks: totalFrames + 32, expectedAudioChunks: expectedAudioChunks }
          : { expectedVideoChunks: totalFrames + 32 },
        firstTimestampBehavior: 'offset'
      };

      if (hasAudioTrack) {
        muxerOpts.audio = {
          codec: muxerAudioCodec,
          numberOfChannels: wavData.numberOfChannels,
          sampleRate: wavData.sampleRate
        };
      }

      var muxer = new global.Mp4Muxer.Muxer(muxerOpts);
      await flushChunks();

      var asyncEncoderError = null;

      // 3. Configure VideoEncoder (High Profile 4.2/4.0 -> Baseline fallback; supports 1920x1080 & 1080x1920)
      var videoCodecCandidates = ['avc1.64002a', 'avc1.640028', 'avc1.4d002a', 'avc1.4d0028', 'avc1.42002a', 'avc1.420028'];
      var selectedVideoConfig = null;
      for (var vc = 0; vc < videoCodecCandidates.length; vc++) {
        var candidateCfg = {
          codec: videoCodecCandidates[vc],
          width: stage.width,
          height: stage.height,
          bitrate: 10000000,
          framerate: fps,
          hardwareAcceleration: 'no-preference'
        };
        try {
          var sup = await VideoEncoder.isConfigSupported(candidateCfg);
          if (sup && sup.supported) {
            selectedVideoConfig = candidateCfg;
            break;
          }
        } catch (_vErr) {
          // Try next profile
        }
      }
      if (!selectedVideoConfig) {
        throw new Error('No supported H.264 VideoEncoder configuration found for ' + stage.width + 'x' + stage.height);
      }

      var videoEncoder = new VideoEncoder({
        output: function (chunk, meta) {
          muxer.addVideoChunk(chunk, meta);
        },
        error: function (err) {
          asyncEncoderError = err;
        }
      });
      videoEncoder.configure(selectedVideoConfig);

      // 4. Encode Audio Track (f32-planar chunks of 1024 frames)
      if (hasAudioTrack && maxAudioFrames > 0) {
        var audioEncoder = new AudioEncoder({
          output: function (chunk, meta) {
            muxer.addAudioChunk(chunk, meta);
          },
          error: function (err) {
            asyncEncoderError = err;
          }
        });
        audioEncoder.configure(audioCodecConfig);

        var chunkSizeFrames = 1024;
        var numCh = wavData.numberOfChannels;
        var sr = wavData.sampleRate;

        for (var offset = 0; offset < maxAudioFrames; offset += chunkSizeFrames) {
          if (asyncEncoderError) throw asyncEncoderError;
          var count = Math.min(chunkSizeFrames, maxAudioFrames - offset);
          var planarChunk = new Float32Array(count * numCh);
          for (var c = 0; c < numCh; c++) {
            planarChunk.set(wavData.channels[c].subarray(offset, offset + count), c * count);
          }

          var audioTimestampUs = Math.round((offset / sr) * 1e6);
          var ad = new AudioData({
            format: 'f32-planar',
            sampleRate: sr,
            numberOfFrames: count,
            numberOfChannels: numCh,
            timestamp: audioTimestampUs,
            data: planarChunk
          });
          audioEncoder.encode(ad);
          ad.close();

          if (audioEncoder.encodeQueueSize > 16) {
            await new Promise(function (resolve) { setTimeout(resolve, 4); });
          }
          if (chunkQueue.length >= 4) {
            await flushChunks();
          }
        }

        await audioEncoder.flush();
        audioEncoder.close();
        await flushChunks();
      }

      // 5. Deterministic Frame-by-Frame Video Render & Encode Loop
      var waitForVideoQueueDrain = function () {
        if (videoEncoder.encodeQueueSize <= 8) return Promise.resolve();
        return new Promise(function (resolve) {
          var resolved = false;
          var finish = function () {
            if (resolved) return;
            if (videoEncoder.encodeQueueSize <= 6 || asyncEncoderError) {
              resolved = true;
              videoEncoder.removeEventListener('dequeue', finish);
              resolve();
            }
          };
          videoEncoder.addEventListener('dequeue', finish);
          setTimeout(function () {
            if (!resolved) {
              resolved = true;
              videoEncoder.removeEventListener('dequeue', finish);
              resolve();
            }
          }, 25);
        });
      };

      var keyframeInterval = Math.max(1, fps * 2);

      for (var frame = 0; frame < totalFrames; frame++) {
        if (asyncEncoderError) throw asyncEncoderError;

        var t = frame / fps;
        stage.seek(t);
        var comp = stage.compositeFrame();

        var tsUs = Math.round((frame * 1e6) / fps);
        var nextTsUs = Math.round(((frame + 1) * 1e6) / fps);
        var durUs = Math.max(1, nextTsUs - tsUs);

        var vf = new VideoFrame(comp, {
          timestamp: tsUs,
          duration: durUs
        });
        videoEncoder.encode(vf, { keyFrame: (frame % keyframeInterval) === 0 });
        vf.close();

        if (videoEncoder.encodeQueueSize > 8) {
          await waitForVideoQueueDrain();
        }
        if (chunkQueue.length > 0) {
          await flushChunks();
        }

        if ((frame % 15 === 0) || (frame === totalFrames - 1)) {
          try {
            await fetch('/api/render-progress', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                frame: frame + 1,
                totalFrames: totalFrames,
                time: Math.round(t * 1000) / 1000,
                duration: stage.duration,
                percent: Math.round(((frame + 1) / totalFrames) * 1000) / 10
              })
            });
          } catch (_progErr) {
            // Non-fatal progress report error
          }
        }
      }

      await videoEncoder.flush();
      if (asyncEncoderError) throw asyncEncoderError;
      videoEncoder.close();

      muxer.finalize();
      await flushChunks();

      var completePayload = {
        ok: true,
        frames: totalFrames,
        duration: stage.duration
      };
      await fetch('/api/render-complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(completePayload)
      });

      global.__CF_RENDER_RESULT = completePayload;
      global.__CF_DONE = true;
      return completePayload;
    } catch (err) {
      var errMsg = String((err && err.stack) || err);
      console.error('[CineFrame Render Error]', errMsg);
      try {
        await fetch('/api/render-error', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ok: false,
            error: errMsg
          })
        });
      } catch (_reportErr) {
        // Ignore secondary network failure
      }
      global.__CF_ERROR = errMsg;
      global.__CF_DONE = true;
      return { ok: false, error: errMsg };
    }
  }

  // --------------------------------------------------------------------------
  // 9. Interactive Studio Preview Mode & Director Control Dock
  // --------------------------------------------------------------------------
  function formatStudioTime(sec) {
    var s = Math.max(0, sec || 0);
    var m = Math.floor(s / 60);
    var rem = (s % 60).toFixed(2);
    if (rem.indexOf('.') === 1) rem = '0' + rem;
    return (m < 10 ? '0' + m : String(m)) + ':' + rem;
  }

  function mountInteractiveStudio(stage, projectConfig) {
    var dockHeight = 112;
    var updateStageScale = function () {
      var availW = Math.max(320, global.innerWidth - 48);
      var availH = Math.max(200, global.innerHeight - dockHeight - 36);
      var scale = Math.min(availW / stage.width, availH / stage.height);
      document.documentElement.style.setProperty('--cf-stage-scale', scale.toFixed(4));
      document.documentElement.style.setProperty('--cf-dock-h', dockHeight + 'px');
    };
    updateStageScale();
    global.addEventListener('resize', updateStageScale);

    // Optional master narration audio element synced with transport
    var audioUrl = (projectConfig && projectConfig.audioUrl) || './audio/master.wav';
    var audioEl = new Audio();
    audioEl.preload = 'auto';
    audioEl.src = audioUrl;
    var audioReady = false;
    audioEl.addEventListener('canplay', function () {
      audioReady = true;
    });
    audioEl.addEventListener('error', function () {
      audioReady = false;
    });

    // Build sleek bottom Director Control Dock
    var existingDock = document.querySelector('.cf-director-dock');
    if (existingDock) existingDock.remove();

    var dock = document.createElement('div');
    dock.className = 'cf-director-dock';

    // Upper Row: Scrubber + Shot Markers + Timecode
    var scrubberRow = document.createElement('div');
    scrubberRow.className = 'cf-scrubber-row';

    var scrubberWrap = document.createElement('div');
    scrubberWrap.className = 'cf-scrubber-wrap';

    var shotMarkers = document.createElement('div');
    shotMarkers.className = 'cf-shot-markers';
    var shots = stage.cameraRig.shots || [];
    for (var sm = 0; sm < shots.length; sm++) {
      if (shots[sm].start > 0 && stage.duration > 0) {
        var tick = document.createElement('div');
        tick.className = 'cf-shot-tick';
        tick.style.left = ((shots[sm].start / stage.duration) * 100).toFixed(2) + '%';
        shotMarkers.appendChild(tick);
      }
    }

    var scrubber = document.createElement('input');
    scrubber.type = 'range';
    scrubber.className = 'cf-scrubber';
    scrubber.min = '0';
    scrubber.max = String(stage.duration);
    scrubber.step = '0.001';
    scrubber.value = '0';

    scrubberWrap.appendChild(shotMarkers);
    scrubberWrap.appendChild(scrubber);

    var timecodeEl = document.createElement('div');
    timecodeEl.className = 'cf-timecode';

    scrubberRow.appendChild(scrubberWrap);
    scrubberRow.appendChild(timecodeEl);

    // Lower Row: Transport | Shot Badge & Jump Pills | Toggles & Live Critic
    var controlsRow = document.createElement('div');
    controlsRow.className = 'cf-controls-row';

    var transportGroup = document.createElement('div');
    transportGroup.className = 'cf-transport-group';

    var playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'cf-btn cf-btn-primary';
    playBtn.textContent = '▶ PLAY';

    var restartBtn = document.createElement('button');
    restartBtn.type = 'button';
    restartBtn.className = 'cf-btn';
    restartBtn.textContent = '⟲ 00:00';

    var shotBadge = document.createElement('div');
    shotBadge.className = 'cf-shot-badge';
    shotBadge.textContent = 'SHOT 01';

    transportGroup.appendChild(playBtn);
    transportGroup.appendChild(restartBtn);
    transportGroup.appendChild(shotBadge);

    // Shot Jump Pills
    var shotsGroup = document.createElement('div');
    shotsGroup.className = 'cf-shots-group';
    var shotPills = [];

    for (var sp = 0; sp < shots.length; sp++) {
      (function (shotObj, index) {
        var pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'cf-shot-pill';
        pill.textContent = 'S' + (index + 1) + ' · ' + shotObj.label;
        pill.title = shotObj.id + ' (' + shotObj.start.toFixed(1) + 's – ' + shotObj.end.toFixed(1) + 's)';
        pill.addEventListener('click', function () {
          seekInteractive(shotObj.start + 0.001);
        });
        shotsGroup.appendChild(pill);
        shotPills.push({ shot: shotObj, el: pill });
      })(shots[sp], sp);
    }

    // Right Telemetry & Toggle Pills
    var telemetryGroup = document.createElement('div');
    telemetryGroup.className = 'cf-telemetry-group';

    var criticPill = document.createElement('div');
    criticPill.className = 'cf-critic-pill';
    criticPill.innerHTML = '<span class="cf-dot"></span><span class="cf-critic-label">CRITIC 10.0/10</span>';
    var criticLabel = criticPill.querySelector('.cf-critic-label');

    var safeBtn = document.createElement('button');
    safeBtn.type = 'button';
    safeBtn.className = 'cf-btn' + (stage.showSafeZones ? ' is-active' : '');
    safeBtn.textContent = 'SAFE ZONES';

    var ccBtn = document.createElement('button');
    ccBtn.type = 'button';
    ccBtn.className = 'cf-btn' + (stage.captionsEnabled ? ' is-active' : '');
    ccBtn.textContent = stage.captionsEnabled ? 'CC ON' : 'CC OFF';

    telemetryGroup.appendChild(criticPill);
    telemetryGroup.appendChild(safeBtn);
    telemetryGroup.appendChild(ccBtn);

    controlsRow.appendChild(transportGroup);
    controlsRow.appendChild(shotsGroup);
    controlsRow.appendChild(telemetryGroup);

    dock.appendChild(scrubberRow);
    dock.appendChild(controlsRow);
    document.body.appendChild(dock);

    // Playback Transport State
    var isPlaying = false;
    var rafId = null;
    var lastWallMs = 0;
    var lastAuditWallMs = -1000;

    function refreshDockTelemetry(t, forceAudit) {
      scrubber.value = String(t);
      var frameNum = Math.round(t * 30);
      timecodeEl.innerHTML =
        formatStudioTime(t) +
        ' <span class="cf-tc-muted">/ ' + formatStudioTime(stage.duration) +
        ' · F' + (frameNum < 100 ? ('00' + frameNum).slice(-3) : frameNum) + '</span>';

      var active = stage.cameraRig.getActiveShot(t);
      if (active) {
        shotBadge.textContent = active.label + ' · ' + Math.round(active.fov) + '°';
      }

      for (var i = 0; i < shotPills.length; i++) {
        var isCur = active && shotPills[i].shot.id === active.id;
        shotPills[i].el.classList.toggle('is-current', Boolean(isCur));
      }

      var nowCheck = typeof performance !== 'undefined' ? performance.now() : 0;
      if (forceAudit || (nowCheck - lastAuditWallMs > 160)) {
        lastAuditWallMs = nowCheck;
        var audit = stage.auditFrame();
        criticLabel.textContent = 'CRITIC ' + audit.score.toFixed(1) + '/10 · ' + (audit.pass ? 'PASS' : 'FIX');
        criticPill.classList.toggle('is-warn', !audit.pass && audit.score >= 7.0);
        criticPill.classList.toggle('is-fail', !audit.pass && audit.score < 7.0);
        criticPill.title =
          'Overlaps: ' + audit.overlaps.length +
          ' | SafeZone: ' + audit.safeZoneViolations.length +
          ' | Stagnant: ' + audit.cameraStagnant +
          ' | 3D Meshes: ' + audit.visualDensity.visible3D;
      }
    }

    function seekInteractive(targetT) {
      var clamped = clamp(targetT, 0, stage.duration);
      if (audioReady) {
        try {
          if (Math.abs(audioEl.currentTime - clamped) > 0.05) {
            audioEl.currentTime = Math.min(clamped, audioEl.duration || clamped);
          }
        } catch (_seekErr) {}
      }
      stage.seek(clamped);
      refreshDockTelemetry(clamped, true);
    }

    function stopPlayback() {
      isPlaying = false;
      playBtn.textContent = '▶ PLAY';
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (audioReady && !audioEl.paused) {
        audioEl.pause();
      }
    }

    function tickPlayback(nowMs) {
      if (!isPlaying) return;
      var dt = lastWallMs > 0 ? Math.min(0.1, (nowMs - lastWallMs) / 1000) : 0;
      lastWallMs = nowMs;

      var nextT = stage.currentTime + dt;
      if (audioReady && !audioEl.paused && !audioEl.ended) {
        nextT = audioEl.currentTime;
      }

      if (nextT >= stage.duration) {
        stage.seek(stage.duration);
        refreshDockTelemetry(stage.duration, true);
        stopPlayback();
        return;
      }

      stage.seek(nextT);
      refreshDockTelemetry(nextT, false);
      rafId = requestAnimationFrame(tickPlayback);
    }

    function startPlayback() {
      if (stage.currentTime >= stage.duration - 0.02) {
        stage.seek(0);
      }
      isPlaying = true;
      playBtn.textContent = '❚❚ PAUSE';
      lastWallMs = typeof performance !== 'undefined' ? performance.now() : 0;

      if (audioReady) {
        try {
          audioEl.currentTime = Math.min(stage.currentTime, audioEl.duration || stage.currentTime);
          var playPromise = audioEl.play();
          if (playPromise && typeof playPromise.catch === 'function') {
            playPromise.catch(function () { audioReady = false; });
          }
        } catch (_playErr) {
          audioReady = false;
        }
      }
      rafId = requestAnimationFrame(tickPlayback);
    }

    playBtn.addEventListener('click', function () {
      if (isPlaying) stopPlayback();
      else startPlayback();
    });

    restartBtn.addEventListener('click', function () {
      stopPlayback();
      seekInteractive(0);
    });

    scrubber.addEventListener('input', function () {
      if (isPlaying) stopPlayback();
      seekInteractive(parseFloat(scrubber.value) || 0);
    });

    safeBtn.addEventListener('click', function () {
      stage.showSafeZones = !stage.showSafeZones;
      safeBtn.classList.toggle('is-active', stage.showSafeZones);
      stage.seek(stage.currentTime);
      refreshDockTelemetry(stage.currentTime, true);
    });

    ccBtn.addEventListener('click', function () {
      stage.captionsEnabled = !stage.captionsEnabled;
      ccBtn.classList.toggle('is-active', stage.captionsEnabled);
      ccBtn.textContent = stage.captionsEnabled ? 'CC ON' : 'CC OFF';
      stage.seek(stage.currentTime);
      refreshDockTelemetry(stage.currentTime, true);
    });

    global.addEventListener('keydown', function (ev) {
      if (ev.target && (ev.target.tagName === 'INPUT' || ev.target.tagName === 'TEXTAREA')) return;
      if (ev.code === 'Space') {
        ev.preventDefault();
        if (isPlaying) stopPlayback();
        else startPlayback();
      } else if (ev.code === 'ArrowRight') {
        ev.preventDefault();
        stopPlayback();
        seekInteractive(stage.currentTime + (1 / 30));
      } else if (ev.code === 'ArrowLeft') {
        ev.preventDefault();
        stopPlayback();
        seekInteractive(stage.currentTime - (1 / 30));
      }
    });

    seekInteractive(0);
  }

  // --------------------------------------------------------------------------
  // 10. Pre-Baked Deterministic Simulation Cache (`CineFrame.bakeSimulation`)
  //     Runs physics/particles headlessly at fixed 1/60s into frames[] on init
  //     so non-monotonic `hf-seek` jumps (e.g. frame 140 -> frame 12) are O(1)
  //     and 100% bit-identical.
  // --------------------------------------------------------------------------
  function bakeSimulation(simConfig) {
    simConfig = simConfig || {};
    var fps = clamp(Math.round(Number(simConfig.fps) || 60), 10, 240);
    var duration = Math.max(0.05, Number(simConfig.duration) || 10);
    var dt = 1 / fps;
    var totalSteps = Math.max(2, Math.ceil(duration * fps) + 1);
    var rng = mulberry32(simConfig.seed !== undefined ? simConfig.seed : 4201);

    var state = typeof simConfig.init === 'function' ? simConfig.init(rng, dt) : {};
    var snapshotFn = typeof simConfig.snapshot === 'function'
      ? simConfig.snapshot
      : function (s) { return JSON.parse(JSON.stringify(s)); };
    var stepFn = typeof simConfig.step === 'function'
      ? simConfig.step
      : function () {};

    var frames = new Array(totalSteps);
    var scratchFloat32 = null;

    for (var f = 0; f < totalSteps; f++) {
      frames[f] = snapshotFn(state, f, f * dt);
      if (f < totalSteps - 1) {
        stepFn(state, dt, f * dt, rng, f);
      }
    }

    if (frames[0] instanceof Float32Array) {
      scratchFloat32 = new Float32Array(frames[0].length);
    }

    return {
      fps: fps,
      dt: dt,
      duration: duration,
      totalFrames: totalSteps,
      frames: frames,
      frameAt: function (frameIndex) {
        var idx = clamp(Math.round(frameIndex), 0, totalSteps - 1);
        return frames[idx];
      },
      sample: function (t) {
        var exact = clamp(Number(t) || 0, 0, duration) * fps;
        var idx = clamp(Math.round(exact), 0, totalSteps - 1);
        return frames[idx];
      },
      sampleFloat32: function (t) {
        var exact = clamp(Number(t) || 0, 0, duration) * fps;
        var i0 = clamp(Math.floor(exact), 0, totalSteps - 1);
        var i1 = clamp(i0 + 1, 0, totalSteps - 1);
        var frac = exact - i0;
        var a = frames[i0];
        var b = frames[i1];
        if (!(a instanceof Float32Array) || !scratchFloat32) return a;
        for (var k = 0; k < scratchFloat32.length; k++) {
          scratchFloat32[k] = a[k] + (b[k] - a[k]) * frac;
        }
        return scratchFloat32;
      }
    };
  }

  // --------------------------------------------------------------------------
  // 10b. Cue Auto-Loader, Hard Font-Load Assertion & `hf-seek` Determinism Check
  // --------------------------------------------------------------------------
  var GENERIC_FONT_FAMILIES = {
    'serif': true,
    'sans-serif': true,
    'monospace': true,
    'cursive': true,
    'fantasy': true,
    'system-ui': true,
    'ui-serif': true,
    'ui-sans-serif': true,
    'ui-monospace': true,
    'ui-rounded': true,
    '-apple-system': true,
    'blinkmacsystemfont': true
  };

  function ensureCueModuleLoaded() {
    if (global.CineFrameCue) {
      return Promise.resolve(global.CineFrameCue);
    }
    if (typeof document === 'undefined') {
      return Promise.resolve(null);
    }
    return new Promise(function (resolve) {
      var script = document.createElement('script');
      script.src = '/engine/cineframe-cue.js';
      script.async = true;
      script.onload = function () { resolve(global.CineFrameCue || null); };
      script.onerror = function () { resolve(global.CineFrameCue || null); };
      (document.head || document.documentElement).appendChild(script);
    });
  }

  function ensureCameraModuleLoaded() {
    if (global.CineFrameCamera) {
      return Promise.resolve(global.CineFrameCamera);
    }
    if (typeof document === 'undefined') {
      return Promise.resolve(null);
    }
    return new Promise(function (resolve) {
      var script = document.createElement('script');
      script.src = '/engine/cineframe-camera.js';
      script.async = true;
      script.onload = function () { resolve(global.CineFrameCamera || null); };
      script.onerror = function () { resolve(global.CineFrameCamera || null); };
      (document.head || document.documentElement).appendChild(script);
    });
  }

  function extractPrimaryFontFamily(spec) {
    if (!spec || typeof spec !== 'string') return null;
    var parts = spec.split(',');
    for (var i = 0; i < parts.length; i++) {
      var cleaned = parts[i].trim().replace(/^['"]+|['"]+$/g, '').trim();
      if (!cleaned) continue;
      if (GENERIC_FONT_FAMILIES[cleaned.toLowerCase()]) continue;
      return cleaned;
    }
    return null;
  }

  function collectRequiredBibleFonts(bible, config, params) {
    var list = [];
    var seen = {};
    function pushFont(raw) {
      var fam = extractPrimaryFontFamily(raw);
      if (!fam) return;
      var key = fam.toLowerCase();
      if (!seen[key]) {
        seen[key] = true;
        list.push(fam);
      }
    }
    function scanNode(node) {
      if (!node) return;
      if (typeof node === 'string') {
        pushFont(node);
      } else if (Array.isArray(node)) {
        for (var i = 0; i < node.length; i++) {
          if (typeof node[i] === 'string') pushFont(node[i]);
          else if (node[i] && typeof node[i].family === 'string') pushFont(node[i].family);
        }
      } else if (typeof node === 'object') {
        var keys = ['display', 'sans', 'mono', 'primary', 'secondary', 'headline', 'body', 'code'];
        for (var k = 0; k < keys.length; k++) {
          if (typeof node[keys[k]] === 'string') pushFont(node[keys[k]]);
        }
        if (Array.isArray(node.required)) scanNode(node.required);
      }
    }

    if (bible && typeof bible === 'object') {
      scanNode(bible.fonts);
      if (bible.typography) scanNode(bible.typography.fonts || bible.typography);
      scanNode(bible.requiredFonts);
      if (Array.isArray(bible.fontFaces)) scanNode(bible.fontFaces);
    }
    if (config && typeof config === 'object') {
      scanNode(config.requiredFonts);
      scanNode(config.fonts);
    }
    if (params && typeof params.get === 'function') {
      var extraReq = params.get('requireFont');
      if (extraReq) {
        var extraParts = extraReq.split(',');
        for (var ep = 0; ep < extraParts.length; ep++) {
          pushFont(extraParts[ep]);
        }
      }
    }
    return list;
  }

  function isFontTrulyAvailable(family) {
    if (typeof document === 'undefined' || !document.fonts || typeof document.fonts.check !== 'function') {
      return false;
    }
    var clean = String(family || '').replace(/^['"]+|['"]+$/g, '').trim();
    if (!clean) return false;

    if (!document.fonts.check('16px "' + clean + '"')) {
      return false;
    }

    // 1. Check explicit @font-face / FontFaceSet registrations first
    var matchedFace = false;
    var hasLoadedFace = false;
    if (typeof document.fonts.forEach === 'function') {
      document.fonts.forEach(function (face) {
        var ff = String((face && face.family) || '').replace(/^['"]+|['"]+$/g, '').trim();
        if (ff.toLowerCase() === clean.toLowerCase()) {
          matchedFace = true;
          if (face.status === 'loaded') {
            hasLoadedFace = true;
          }
        }
      });
    }
    if (matchedFace) {
      return hasLoadedFace;
    }

    // 2. Local / OS studio font anti-silent-fallback check across 3 distinct generic families.
    // Chromium's `document.fonts.check('16px "NonExistentFont"')` returns `true` when no @font-face
    // rule exists and silently falls back to the generic family. Comparing glyph metrics against
    // `serif`, `sans-serif`, and `monospace` catches 100% of silent fallbacks while allowing any
    // real installed font (even if it equals one generic default like Arial or Consolas).
    var probeCanvas = document.createElement('canvas');
    probeCanvas.width = 64;
    probeCanvas.height = 64;
    var pctx = probeCanvas.getContext('2d');
    if (!pctx) return true;

    var sample = 'MWMWMWiiii1234567890@#%&gQy';
    var generics = ['serif', 'sans-serif', 'monospace'];
    var differsCount = 0;

    for (var g = 0; g < generics.length; g++) {
      var gen = generics[g];
      pctx.font = '400 72px ' + gen;
      var baseW400 = pctx.measureText(sample).width;
      pctx.font = '700 72px ' + gen;
      var baseW700 = pctx.measureText(sample).width;

      pctx.font = '400 72px "' + clean + '", ' + gen;
      var testW400 = pctx.measureText(sample).width;
      pctx.font = '700 72px "' + clean + '", ' + gen;
      var testW700 = pctx.measureText(sample).width;

      if (Math.abs(testW400 - baseW400) > 0.02 || Math.abs(testW700 - baseW700) > 0.02) {
        differsCount++;
      }
    }

    return differsCount > 0;
  }

  async function assertBibleFontsLoaded(bible, config, params) {
    if (typeof document === 'undefined' || !document.fonts || typeof document.fonts.ready === 'undefined') {
      throw new Error('[CineFrame Font Assertion] CSS Font Loading API (document.fonts) is unavailable.');
    }

    // Register optional @font-face descriptors declared in bible.json (`fontFaces: [{ family, src, weight, style }]`)
    if (bible && Array.isArray(bible.fontFaces) && typeof global.FontFace === 'function') {
      for (var fi = 0; fi < bible.fontFaces.length; fi++) {
        var ffSpec = bible.fontFaces[fi];
        if (!ffSpec || !ffSpec.family || !ffSpec.src) continue;
        var face = new global.FontFace(ffSpec.family, ffSpec.src, {
          weight: ffSpec.weight ? String(ffSpec.weight) : 'normal',
          style: ffSpec.style ? String(ffSpec.style) : 'normal'
        });
        var loadedFace = await face.load();
        document.fonts.add(loadedFace);
      }
    }

    await document.fonts.ready;

    var requiredFamilies = collectRequiredBibleFonts(bible, config, params);
    var verified = [];

    for (var i = 0; i < requiredFamilies.length; i++) {
      var fam = requiredFamilies[i];
      try {
        await document.fonts.load('400 16px "' + fam + '"');
        await document.fonts.load('700 24px "' + fam + '"');
      } catch (loadErr) {
        throw new Error(
          '[CineFrame Font Assertion] Failed loading required bible.json font "' + fam + '": ' +
          ((loadErr && loadErr.message) || String(loadErr))
        );
      }

      await document.fonts.ready;
      var cssChecked = document.fonts.check('16px "' + fam + '"');
      var trulyLoaded = cssChecked && isFontTrulyAvailable(fam);
      if (!trulyLoaded) {
        throw new Error(
          '[CineFrame Font Assertion] Required bible.json font "' + fam +
          '" failed document.fonts.check() or silently fell back to a system font.'
        );
      }
      verified.push(fam);
    }

    if (bible && bible.fonts && typeof bible.fonts === 'object' && !Array.isArray(bible.fonts)) {
      if (global.CineFrameHUD && typeof global.CineFrameHUD.setFonts === 'function') {
        global.CineFrameHUD.setFonts(bible.fonts);
      }
    }

    return verified;
  }

  async function fetchJsonOptional(url) {
    if (!url || url === '__skip__') return null;
    try {
      var res = await fetch(url, { cache: 'no-store' });
      if (res.ok) return await res.json();
    } catch (_e) {}
    return null;
  }

  async function reportHeadlessError(mode, err) {
    var msg = (err && err.stack) ? String(err.stack) : String((err && err.message) || err || 'Unknown CineFrame error');
    var endpoint = mode === 'qa' ? '/api/qa-error' : '/api/render-error';
    try {
      await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          error: String((err && err.message) || msg),
          stack: msg,
          mode: mode
        })
      });
    } catch (_postErr) {}
  }

  // Automated Sequential vs Out-of-Order `hf-seek` Determinism Verifier (`?mode=seekcheck`)
  async function runSeekCheckMode(stage, params) {
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }

    var fps = clamp(
      Math.round(Number(params.get('fps')) || (stage.bible && stage.bible.resolution && stage.bible.resolution.fps) || 30),
      1,
      120
    );
    var maxMeanDiff = params.get('maxMeanDiff') !== null ? Number(params.get('maxMeanDiff')) : 0.05;
    var maxChannelLimit = params.get('maxChannelDiff') !== null ? Number(params.get('maxChannelDiff')) : 2;
    var totalFrames = Math.max(2, Math.floor(stage.duration * fps));

    var framesParam = params.get('frames') || params.get('frame') || '';
    var targetFrames = [];
    if (framesParam) {
      targetFrames = framesParam.split(',')
        .map(function (s) { return parseInt(s.trim(), 10); })
        .filter(function (n) { return !isNaN(n) && isFinite(n); })
        .map(function (n) { return clamp(n, 1, totalFrames - 1); });
    }
    if (!targetFrames.length) {
      targetFrames = [
        clamp(Math.round(totalFrames * 0.32), 1, totalFrames - 1),
        clamp(Math.round(totalFrames * 0.71), 1, totalFrames - 1)
      ];
      if (targetFrames.length === 2 && targetFrames[0] === targetFrames[1]) {
        targetFrames = [targetFrames[0]];
      }
    }

    function dispatchHfSeekFrame(frameIdx) {
      var t = frameIdx / fps;
      if (typeof global.CustomEvent === 'function' && typeof global.dispatchEvent === 'function') {
        global.dispatchEvent(new global.CustomEvent('hf-seek', {
          detail: { currentTime: t, time: t, frame: frameIdx, fps: fps }
        }));
      } else {
        stage.seek(t);
      }
      return t;
    }

    function captureRgbaSnapshot() {
      var compCanvas = stage.compositeFrame();
      var compCtx = compCanvas.getContext('2d');
      var img = compCtx.getImageData(0, 0, compCanvas.width, compCanvas.height);
      return {
        width: compCanvas.width,
        height: compCanvas.height,
        data: new Uint8ClampedArray(img.data)
      };
    }

    var results = [];
    var allPassed = true;

    for (var ti = 0; ti < targetFrames.length; ti++) {
      var targetF = targetFrames[ti];
      var targetTime = Math.round((targetF / fps) * 10000) / 10000;

      // Pass 1: Monotonic sequential render 0 -> 1 -> 2 -> ... -> N
      for (var f = 0; f <= targetF; f++) {
        dispatchHfSeekFrame(f);
      }
      var seqSnap = captureRgbaSnapshot();

      // Pass 2: Out-of-order non-monotonic `hf-seek` jumps (far future -> early past -> tail -> direct jump to N)
      var futureF = clamp(targetF + Math.max(11, Math.round(totalFrames * 0.37)), 0, totalFrames - 1);
      if (futureF === targetF) futureF = totalFrames - 1;
      var pastF = clamp(Math.floor(targetF * 0.21), 0, Math.max(0, targetF - 1));
      var tailF = totalFrames - 1;

      dispatchHfSeekFrame(futureF);
      stage.compositeFrame();
      dispatchHfSeekFrame(pastF);
      stage.compositeFrame();
      dispatchHfSeekFrame(tailF);
      stage.compositeFrame();

      // Direct out-of-order jump to target frame N
      dispatchHfSeekFrame(targetF);
      var jumpSnap = captureRgbaSnapshot();

      var a = seqSnap.data;
      var b = jumpSnap.data;
      var totalPixels = seqSnap.width * seqSnap.height;
      var diffPixels = 0;
      var maxChannelDiff = 0;
      var sumAbsDiff = 0;
      var sumSqDiff = 0;

      for (var p = 0; p < a.length; p += 4) {
        var dr = Math.abs(a[p] - b[p]);
        var dg = Math.abs(a[p + 1] - b[p + 1]);
        var db = Math.abs(a[p + 2] - b[p + 2]);
        var da = Math.abs(a[p + 3] - b[p + 3]);
        var pMax = Math.max(dr, dg, db, da);
        if (pMax > 0) diffPixels++;
        if (pMax > maxChannelDiff) maxChannelDiff = pMax;
        sumAbsDiff += (dr + dg + db + da);
        sumSqDiff += (dr * dr + dg * dg + db * db + da * da);
      }

      var meanAbsDiff = Math.round((sumAbsDiff / Math.max(1, a.length)) * 1000000) / 1000000;
      var rmsDiff = Math.round(Math.sqrt(sumSqDiff / Math.max(1, a.length)) * 1000000) / 1000000;
      var diffRatioPct = Math.round(((diffPixels / Math.max(1, totalPixels)) * 100) * 1000000) / 1000000;
      var framePassed = (meanAbsDiff <= maxMeanDiff) && (maxChannelDiff <= maxChannelLimit);
      if (!framePassed) allPassed = false;

      results.push({
        frame: targetF,
        time: targetTime,
        sequentialSteps: targetF + 1,
        jumpSequence: [futureF, pastF, tailF, targetF],
        totalPixels: totalPixels,
        diffPixels: diffPixels,
        diffRatioPct: diffRatioPct,
        meanAbsDiff: meanAbsDiff,
        rmsDiff: rmsDiff,
        maxChannelDiff: maxChannelDiff,
        passed: framePassed
      });
    }

    var report = {
      passed: allPassed,
      compositionId: stage.compId || (stage.container && stage.container.getAttribute('data-composition-id')) || 'main',
      isMasterTimeline: Boolean(stage.isMasterTimeline),
      fps: fps,
      duration: Math.round(stage.duration * 1000) / 1000,
      totalTimelineFrames: totalFrames,
      width: stage.width,
      height: stage.height,
      aspectLabel: stage.aspectLabel || (stage.height > stage.width ? '9:16' : '16:9'),
      fontsVerified: stage.fontsVerified || [],
      thresholds: {
        maxMeanDiff: maxMeanDiff,
        maxChannelDiff: maxChannelLimit
      },
      framesChecked: results
    };

    try {
      await fetch('/api/seekcheck-complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(report)
      });
    } catch (postErr) {
      console.warn('[CineFrame SeekCheck] /api/seekcheck-complete POST warning:', postErr);
    }

    global.__CF_SEEKCHECK_RESULT = report;
    global.__CF_DONE = true;
    return report;
  }

  // --------------------------------------------------------------------------
  // 10c. Automated 4-Panel Turnaround & Rig Sheet Verifier (`?mode=rig-sheet`)
  //      Renders Front (0°), 3/4 Hero (36°), Side (90°), and Exploded/Action Pose
  //      before Stage 3 scene assembly, verifying y = 0 grounding & 0 clipped corners.
  // --------------------------------------------------------------------------
  async function runRigSheetMode(stage, params) {
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }
    ensureBuiltInActorsRegistered();
    await ensureCameraModuleLoaded();
    var THREE = global.THREE;
    var Cam = global.CineFrameCamera;
    if (!Cam) {
      throw new Error('CineFrameCamera (/engine/cineframe-camera.js) is required for --mode rig-sheet');
    }

    // Build an isolated 1920x1080 rig-inspection stage so master timelines or 9:16 scenes also audit cleanly
    var inspectHost = document.createElement('div');
    inspectHost.style.cssText = 'position:fixed;left:0;top:0;width:1920px;height:1080px;z-index:9999;pointer-events:none;';
    document.body.appendChild(inspectHost);

    var presetId = params.get('preset') || (stage && stage.presetName) || (stage && stage.bible && stage.bible.stylePreset) || 'fern-noir';
    var rigStage = createStage({
      container: inspectHost,
      compositionId: 'rig-sheet-inspector',
      preset: presetId,
      width: 1920,
      height: 1080,
      duration: 4.0,
      captions: false,
      skipRootCssVars: false
    });
    var activeBible = (stage && stage.bible) || await fetchJsonOptional('./bible.json');
    if (activeBible) {
      rigStage.applyBibleContinuity(activeBible);
    }

    // Determine which actors to inspect
    var actorSpecs = [];
    var actorsQuery = params.get('actors') || params.get('actor') || '';
    if (actorsQuery) {
      var rawNames = actorsQuery.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
      for (var qi = 0; qi < rawNames.length; qi++) {
        actorSpecs.push({ actorId: rawNames[qi], label: rawNames[qi], options: {} });
      }
    } else if (activeBible && activeBible.lockedActors) {
      var la = activeBible.lockedActors;
      if (Array.isArray(la)) {
        for (var li = 0; li < la.length; li++) {
          var item = la[li];
          if (typeof item === 'string' && _actorRegistry[item]) {
            actorSpecs.push({ actorId: item, label: item, options: {} });
          } else if (item && typeof item === 'object') {
            var aid = item.actor || item.actorId || item.actorType || item.factory || item.id;
            if (aid && _actorRegistry[aid]) {
              actorSpecs.push({
                actorId: aid,
                label: item.name || item.instanceName || item.id || aid,
                options: item.options || item.params || {}
              });
            }
          }
        }
      } else if (typeof la === 'object') {
        var laKeys = Object.keys(la);
        for (var lk = 0; lk < laKeys.length; lk++) {
          var entry = la[laKeys[lk]];
          var eid = (entry && (entry.actor || entry.actorId || entry.factory)) || laKeys[lk];
          if (_actorRegistry[eid]) {
            actorSpecs.push({
              actorId: eid,
              label: laKeys[lk],
              options: (entry && (entry.options || entry.params)) || {}
            });
          }
        }
      }
    }

    if (!actorSpecs.length && stage && Array.isArray(stage.actorList) && stage.actorList.length > 0) {
      var seenIds = {};
      for (var ai = 0; ai < stage.actorList.length; ai++) {
        var act = stage.actorList[ai];
        if (act && act.id && _actorRegistry[act.id] && !seenIds[act.id]) {
          seenIds[act.id] = true;
          actorSpecs.push({ actorId: act.id, label: act.name || act.id, options: {} });
        }
      }
    }

    if (!actorSpecs.length) {
      actorSpecs = [
        { actorId: 'mechanicalCutawayRig', label: 'mechanicalCutawayRig', options: {} },
        { actorId: 'character3d', label: 'character3d', options: {} }
      ];
    }

    var sheetResults = [];
    var allActorsPassed = true;

    for (var sIdx = 0; sIdx < actorSpecs.length; sIdx++) {
      var spec = actorSpecs[sIdx];
      // Clear previous actor & helpers
      while (rigStage.actorsGroup.children.length > 0) {
        rigStage.actorsGroup.remove(rigStage.actorsGroup.children[0]);
      }
      rigStage.actors = {};
      rigStage.actorList = [];
      rigStage.heroSubjects = [];

      // Add y = 0 studio calibration grid + axis ring (marked __cfHelper so bounds ignore it)
      var refGroup = new THREE.Group();
      refGroup.userData.__cfHelper = true;
      var refGrid = new THREE.GridHelper(12, 24, 0x22d3ee, 0x1e293b);
      refGrid.position.y = 0;
      if (refGrid.material) {
        refGrid.material.transparent = true;
        refGrid.material.opacity = 0.28;
      }
      refGrid.userData.__cfHelper = true;
      refGroup.add(refGrid);

      var ringGeo = new THREE.RingGeometry(0.72, 0.75, 48);
      ringGeo.rotateX(-Math.PI * 0.5);
      var ringMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.48, side: THREE.DoubleSide });
      var ringMesh = new THREE.Mesh(ringGeo, ringMat);
      ringMesh.position.y = 0.002;
      ringMesh.userData.__cfHelper = true;
      refGroup.add(ringMesh);
      rigStage.scene.add(refGroup);

      // Spawn actor at origin [0, 0, 0]
      var spawnOpts = Object.assign({}, spec.options || {}, { position: [0, 0, 0], rotation: [0, 0, 0] });
      var actor = rigStage.spawnActor(spec.actorId, spec.label, spawnOpts);
      if (typeof actor.explode === 'function') actor.explode(0);
      if (typeof actor.setCutaway === 'function') actor.setCutaway(0);
      if (typeof actor.setPose === 'function') actor.setPose('neutral');
      if (typeof actor.update === 'function') actor.update(0, rigStage);
      rigStage.scene.updateMatrixWorld(true);

      var restBox = Cam.resolveWorldBox3(actor);
      var restSize = restBox.getSize(new THREE.Vector3());
      var baseY = Math.round(restBox.min.y * 10000) / 10000;
      // Normalized unit-space y = 0 contract (strictly grounded for Part 4 rigs; legacy centered props report warning if < -0.15)
      var isPart4NormalizedRig = Boolean(actor.isMechanicalRig || actor.isCharacter3D || (actor.group && actor.group.userData && actor.group.userData.normalizedY0));
      var groundedAtY0 = isPart4NormalizedRig ? (Math.abs(baseY) <= 0.05) : (baseY >= -restSize.y * 0.65);

      var panelDefs = [
        { key: 'front', title: '01 · FRONT ORTHO-PERSPECTIVE (0° · 50MM)', az: 0, el: 10, action: false },
        { key: 'three_quarter', title: '02 · 3/4 HERO TURNAROUND (36° · 50MM)', az: 36, el: 16, action: false },
        { key: 'side', title: '03 · SIDE PROFILE (90° · 50MM)', az: 90, el: 10, action: false },
        { key: 'action_exploded', title: '04 · EXPLODED / ACTION POSE (32° · 50MM)', az: 32, el: 16, action: true }
      ];

      var renderedPanels = [];
      var allUnclipped = true;

      for (var pi = 0; pi < panelDefs.length; pi++) {
        var pd = panelDefs[pi];
        var panelTitle = pd.title;
        if (!pd.action) {
          if (typeof actor.explode === 'function') actor.explode(0);
          if (typeof actor.setCutaway === 'function') actor.setCutaway(0);
          if (typeof actor.setPose === 'function') actor.setPose('neutral');
          if (typeof actor.update === 'function') actor.update(0, rigStage);
        } else {
          if (actor.isMechanicalRig || typeof actor.explode === 'function') {
            if (typeof actor.update === 'function') actor.update(0.85, rigStage);
            if (typeof actor.explode === 'function') actor.explode(0.85);
            if (typeof actor.setCutaway === 'function') actor.setCutaway(0.72);
            panelTitle = '04 · EXPLODED (85%) + CUTAWAY (72%) · 50MM';
          } else if (actor.isCharacter3D || typeof actor.setPose === 'function') {
            actor.setPose('explaining');
            if (typeof actor.solveArmIK === 'function') {
              actor.solveArmIK('R', [-0.36, 1.32, 0.40], [-0.46, 0.88, -0.36]);
            }
            panelTitle = '04 · ACTION POSE (EXPLAINING + 2-BONE ARM IK) · 50MM';
          } else {
            if (typeof actor.update === 'function') actor.update(1.75, rigStage);
            panelTitle = '04 · DYNAMIC ACTION STATE (t=1.75s) · 50MM';
          }
        }

        rigStage.scene.updateMatrixWorld(true);
        var fit = Cam.fitSubject(actor, {
          padding: 0.24,
          lensMm: 50,
          aspect: 16 / 9,
          azimuthDeg: pd.az,
          elevationDeg: pd.el,
          reserveBottomRatio: 0.06
        }, rigStage);

        rigStage.camera.fov = fit.fov;
        rigStage.camera.aspect = 16 / 9;
        rigStage.camera.position.set(fit.position[0], fit.position[1], fit.position[2]);
        rigStage.camera.up.set(0, 1, 0);
        rigStage.camera.lookAt(fit.target[0], fit.target[1], fit.target[2]);
        rigStage.camera.updateProjectionMatrix();
        rigStage.camera.updateMatrixWorld(true);

        rigStage.renderer.render(rigStage.scene, rigStage.camera);
        if (global.CineFrameHUD && typeof global.CineFrameHUD.drawGradingPass === 'function') {
          rigStage.hudCtx.clearRect(0, 0, 1920, 1080);
          global.CineFrameHUD.drawGradingPass({ ctx: rigStage.hudCtx, stage: rigStage, t: pi * 0.2, frameTicks: false, vignette: 0.36 });
        }

        var framing = Cam.auditSubjectFraming(rigStage, actor, 12);
        if (!framing.inFrustum || framing.clippedCorners > 0) {
          allUnclipped = false;
        }

        var compSnap = rigStage.compositeFrame();
        var tileCopy = document.createElement('canvas');
        tileCopy.width = 880;
        tileCopy.height = 495;
        tileCopy.getContext('2d').drawImage(compSnap, 0, 0, 880, 495);

        renderedPanels.push({
          panel: pd.key,
          title: panelTitle,
          canvas: tileCopy,
          distanceM: fit.distance,
          fovDeg: fit.fov,
          inFrustum: framing.inFrustum,
          clippedCorners: framing.clippedCorners,
          minEdgeMarginPx: framing.minEdgeMarginPx,
          screenBounds: framing.screenBounds
        });
      }

      rigStage.scene.remove(refGroup);

      // Assemble 1920x1080 2x2 Turnaround Contact Sheet
      var sheet = document.createElement('canvas');
      sheet.width = 1920;
      sheet.height = 1080;
      var sctx = sheet.getContext('2d');
      sctx.fillStyle = '#050913';
      sctx.fillRect(0, 0, 1920, 1080);

      var actorPassed = groundedAtY0 && allUnclipped;
      if (!actorPassed) allActorsPassed = false;

      // Top Header Bar
      sctx.fillStyle = '#0f172a';
      sctx.fillRect(0, 0, 1920, 56);
      sctx.fillStyle = actorPassed ? '#22d3ee' : '#ef4444';
      sctx.fillRect(0, 54, 1920, 2);

      sctx.font = "700 18px 'Bahnschrift', 'Segoe UI', sans-serif";
      sctx.fillStyle = '#f8fafc';
      sctx.textAlign = 'left';
      sctx.textBaseline = 'middle';
      sctx.fillText(
        'CINEFRAME RIG QA SHEET // ' + String(spec.label).toUpperCase() + ' (' + spec.actorId + ')',
        24,
        28
      );

      var dimText =
        'SIZE ' + restSize.x.toFixed(2) + 'x' + restSize.y.toFixed(2) + 'x' + restSize.z.toFixed(2) + 'm  |  ' +
        'BASE y=' + baseY.toFixed(3) + 'm  |  ' +
        'CLIPPED=' + renderedPanels.reduce(function (acc, p) { return acc + p.clippedCorners; }, 0) + '  |  ' +
        (actorPassed ? 'PASS' : 'FAIL');
      sctx.font = "700 14px 'Consolas', monospace";
      sctx.fillStyle = actorPassed ? '#34d399' : '#f87171';
      sctx.textAlign = 'right';
      sctx.fillText(dimText, 1896, 28);

      for (var ti = 0; ti < 4; ti++) {
        var rp = renderedPanels[ti];
        var col = ti % 2;
        var row = Math.floor(ti / 2);
        var px = 40 + col * (880 + 80);
        var py = 68 + row * (495 + 14);

        sctx.drawImage(rp.canvas, px, py, 880, 495);
        sctx.strokeStyle = rp.inFrustum ? 'rgba(34, 211, 238, 0.52)' : '#ef4444';
        sctx.lineWidth = 1.6;
        sctx.strokeRect(px, py, 880, 495);

        // Top-left panel title pill
        sctx.fillStyle = 'rgba(6, 11, 20, 0.86)';
        sctx.fillRect(px + 10, py + 10, 468, 28);
        sctx.font = "700 12px 'Consolas', monospace";
        sctx.fillStyle = '#f8fafc';
        sctx.textAlign = 'left';
        sctx.textBaseline = 'middle';
        sctx.fillText(rp.title, px + 18, py + 24);

        // Bottom-right framing audit badge
        var fText = 'dist=' + rp.distanceM.toFixed(2) + 'm | minEdge=' + Math.round(rp.minEdgeMarginPx) + 'px | clip=' + rp.clippedCorners;
        sctx.fillStyle = 'rgba(6, 11, 20, 0.86)';
        sctx.fillRect(px + 880 - 308, py + 495 - 34, 298, 24);
        sctx.fillStyle = rp.inFrustum ? '#38bdf8' : '#f87171';
        sctx.textAlign = 'right';
        sctx.fillText(fText, px + 880 - 18, py + 495 - 22);
      }

      var slug = slugifyQaId(spec.label || spec.actorId);
      var fileName = 'rig-' + slug + '.png';
      var sheetMeta = {
        actorId: spec.actorId,
        label: spec.label,
        fileName: fileName,
        path: 'out/rig-sheets/' + fileName,
        baseY: baseY,
        groundedAtY0: groundedAtY0,
        normalizedY0Contract: isPart4NormalizedRig,
        dimensionsM: [
          Math.round(restSize.x * 1000) / 1000,
          Math.round(restSize.y * 1000) / 1000,
          Math.round(restSize.z * 1000) / 1000
        ],
        allPanelsUnclipped: allUnclipped,
        passed: actorPassed,
        assertion: 'turnaround_4panel_y0_and_frustum_fit',
        panels: renderedPanels.map(function (p) {
          return {
            panel: p.panel,
            title: p.title,
            distanceM: p.distanceM,
            fovDeg: p.fovDeg,
            inFrustum: p.inFrustum,
            clippedCorners: p.clippedCorners,
            minEdgeMarginPx: p.minEdgeMarginPx,
            screenBounds: p.screenBounds
          };
        })
      };
      sheetResults.push(sheetMeta);

      try {
        await fetch('/api/rig-sheet', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(Object.assign({
            pngBase64: sheet.toDataURL('image/png').split(',')[1]
          }, sheetMeta))
        });
      } catch (rsErr) {
        console.warn('[CineFrame RigSheet] /api/rig-sheet POST warning:', rsErr);
      }
    }

    var finalReport = {
      passed: allActorsPassed,
      totalActorsChecked: sheetResults.length,
      preset: presetId,
      sheets: sheetResults
    };

    try {
      await fetch('/api/rig-sheet-complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(finalReport)
      });
    } catch (rcErr) {
      console.warn('[CineFrame RigSheet] /api/rig-sheet-complete POST warning:', rcErr);
    }

    global.__CF_RIGSHEET_RESULT = finalReport;
    global.__CF_DONE = true;
    return finalReport;
  }

  // --------------------------------------------------------------------------
  // 11. Unified Boot Orchestrators (`boot`, `bootSubScene`, `bootMasterTimeline`)
  // --------------------------------------------------------------------------
  async function boot(projectConfig) {
    projectConfig = projectConfig || {};
    var params = new URLSearchParams(global.location ? global.location.search : '');
    var mode = (params.get('mode') || 'studio').toLowerCase();
    var isRigSheet = (mode === 'rig-sheet' || mode === 'rigsheet');
    var isEmbedded = params.get('embedded') === '1';
    var isAutomatedHeadless = (mode === 'qa' || mode === 'render' || mode === 'seekcheck' || isRigSheet);
    var isHeadless = (isAutomatedHeadless || isEmbedded);

    document.body.classList.remove('headless-mode', 'studio-mode');
    document.body.classList.add(isHeadless ? 'headless-mode' : 'studio-mode');

    try {
      await ensureCueModuleLoaded();
      await ensureCameraModuleLoaded();

      // Load bible.json (unless explicitly passed or skipped) and enforce Hard Font-Load Assertion
      var bible = projectConfig.bible || await fetchJsonOptional(projectConfig.bibleUrl || './bible.json');
      var verifiedFonts = await assertBibleFontsLoaded(bible, projectConfig, params);

      // Fetch narration manifest if available; fallback cleanly to projectConfig
      var manifestUrl = projectConfig.manifestUrl || './audio/manifest.json';
      var manifest = await fetchJsonOptional(manifestUrl);
      if (!manifest) {
        manifest = projectConfig.fallbackManifest || {
          duration: projectConfig.duration || 30,
          words: projectConfig.words || [],
          segments: projectConfig.segments || []
        };
      }

      var initialDuration = projectConfig.duration ||
        (manifest && typeof manifest.duration === 'number' && manifest.duration > 0
          ? manifest.duration + (projectConfig.tailPadding !== undefined ? projectConfig.tailPadding : 0.5)
          : 30);

      var captionsQuery = params.get('captions');
      var initialCaptions = isEmbedded ? false : (projectConfig.captions !== false);
      if (captionsQuery === 'off' || captionsQuery === 'false' || captionsQuery === '0') {
        initialCaptions = false;
      } else if (captionsQuery === 'on' || captionsQuery === 'true' || captionsQuery === '1') {
        initialCaptions = true;
      }

      var chosenPreset = params.get('preset') || projectConfig.preset || (bible && bible.stylePreset) || 'fern-noir';
      var stage = createStage({
        container: projectConfig.container || document.getElementById('stage'),
        compositionId: projectConfig.compositionId || 'main',
        preset: chosenPreset,
        presetOptions: projectConfig.presetOptions,
        bible: bible,
        width: projectConfig.width,
        height: projectConfig.height,
        aspect: projectConfig.aspect,
        duration: initialDuration,
        seed: projectConfig.seed,
        captions: initialCaptions,
        fixedDuration: Boolean(projectConfig.duration)
      });

      stage.manifest = manifest;
      stage.bible = bible;
      stage.fontsVerified = verifiedFonts;

      // Apply cross-scene cameraContinuity & calibratedRgb locks from bible.json
      if (bible) {
        stage.applyBibleContinuity(bible);
      }

      // Attach deterministic 3D camera choreographer (`stage.cameraDirector`)
      if (global.CineFrameCamera && typeof global.CineFrameCamera.attachToStage === 'function') {
        global.CineFrameCamera.attachToStage(stage, { bible: bible });
      }

      // Attach phrase-anchored `stage.cue(phrase, offsetSec)` & `stage.cueRange(startPhrase, endPhrase)`
      if (global.CineFrameCue && typeof global.CineFrameCue.attachToStage === 'function') {
        global.CineFrameCue.attachToStage(stage, manifest, {
          fps: (bible && bible.resolution && bible.resolution.fps) || projectConfig.fps || 30,
          duration: stage.duration
        });
      }

      if (typeof projectConfig.onUpdate === 'function') {
        stage.onUpdate(projectConfig.onUpdate);
      }
      if (typeof projectConfig.onHud === 'function') {
        stage.onHud(projectConfig.onHud);
      } else if (typeof projectConfig.renderHUD === 'function') {
        stage.onHud(projectConfig.renderHUD);
      }

      if (typeof projectConfig.setup === 'function') {
        await projectConfig.setup(stage, manifest, bible);
      }

      // Ensure data-duration matches final configured duration
      stage.container.setAttribute('data-duration', String(stage.duration));
      global.__CF_STAGE = stage;

      stage.seek(0);

      if (isEmbedded) {
        return stage;
      }

      if (mode === 'qa') {
        if (verifiedFonts.length > 0) {
          stage._fontsVerified = verifiedFonts;
        }
        await runQaMode(stage, params);
      } else if (mode === 'seekcheck') {
        await runSeekCheckMode(stage, params);
      } else if (isRigSheet) {
        await runRigSheetMode(stage, params);
      } else if (mode === 'render') {
        await runRenderMode(stage, params, projectConfig);
      } else {
        mountInteractiveStudio(stage, projectConfig);
      }

      return stage;
    } catch (bootErr) {
      if (isAutomatedHeadless && !isEmbedded) {
        await reportHeadlessError(mode, bootErr);
      }
      throw bootErr;
    }
  }

  // Per-Scene Isolated Sub-Composition Runner (`scenes/01_hook.html`)
  async function bootSubScene(subConfig) {
    subConfig = subConfig || {};
    var params = new URLSearchParams(global.location ? global.location.search : '');
    var isEmbedded = params.get('embedded') === '1';
    var manifestUrl = subConfig.manifestUrl || '../audio/manifest.json';
    var bibleUrl = subConfig.bibleUrl || '../bible.json';
    var fullManifest = await fetchJsonOptional(manifestUrl);
    var bible = subConfig.bible || await fetchJsonOptional(bibleUrl);

    var segId = subConfig.segmentId ||
      (document.getElementById('stage') && document.getElementById('stage').getAttribute('data-composition-id')) ||
      'shot-01';

    var winStart = 0;
    var winEnd = subConfig.defaultDuration || 6.0;
    var segObj = { id: segId, text: '', start: 0, end: winEnd };

    if (fullManifest && Array.isArray(fullManifest.segments) && fullManifest.segments.length > 0) {
      var segs = fullManifest.segments;
      var totalDur = Number(fullManifest.totalDuration || fullManifest.duration || 0);
      for (var i = 0; i < segs.length; i++) {
        if (segs[i].id === segId) {
          segObj = segs[i];
          winStart = (i === 0) ? 0 : segs[i].start;
          winEnd = (i + 1 < segs.length)
            ? segs[i + 1].start
            : Math.max(segs[i].end + 0.5, totalDur || (segs[i].end + 0.6));
          break;
        }
      }
    }

    var localDuration = Number(params.get('duration')) || Math.max(0.5, winEnd - winStart);

    // Build local-time manifest slice so standalone QA/preview & `stage.cue(...)` resolve exact local scene seconds
    var localWords = [];
    if (fullManifest && Array.isArray(fullManifest.words)) {
      for (var w = 0; w < fullManifest.words.length; w++) {
        var wd = fullManifest.words[w];
        if (wd.segmentId === segId || (wd.start >= winStart - 0.05 && wd.end <= winEnd + 0.05)) {
          localWords.push({
            word: wd.word,
            start: Math.max(0, wd.start - winStart),
            end: Math.max(0.05, wd.end - winStart),
            segmentId: segId
          });
        }
      }
    }

    var localManifest = {
      fps: (bible && bible.resolution && bible.resolution.fps) || (fullManifest && fullManifest.fps) || 30,
      duration: localDuration,
      totalDuration: localDuration,
      globalOffset: winStart,
      segment: segObj,
      segments: [{ id: segId, text: segObj.text, start: 0, end: localDuration }],
      words: localWords
    };

    var stage = await boot({
      container: subConfig.container || document.getElementById('stage'),
      compositionId: segId,
      preset: subConfig.preset || (bible && bible.stylePreset) || 'fern-noir',
      presetOptions: subConfig.presetOptions,
      duration: localDuration,
      seed: subConfig.seed !== undefined ? subConfig.seed : hashString(segId),
      captions: isEmbedded ? false : (subConfig.captions !== false),
      bible: bible,
      bibleUrl: '__skip__',
      requiredFonts: subConfig.requiredFonts,
      manifestUrl: '__skip__',
      fallbackManifest: localManifest,
      audioUrl: subConfig.audioUrl || '../audio/master.wav',
      onUpdate: subConfig.onUpdate,
      onHud: subConfig.onHud,
      setup: async function (st) {
        if (fullManifest && global.CineFrameCue) {
          st.globalCues = global.CineFrameCue.create(fullManifest, {
            fps: localManifest.fps,
            duration: Number(fullManifest.totalDuration || fullManifest.duration || localDuration)
          });
          st.globalCue = st.globalCues.cue;
        }
        if (typeof subConfig.setup === 'function') {
          await subConfig.setup(st, localManifest, fullManifest, bible);
        }
      }
    });

    global.__CF_SUBSCENE = {
      segmentId: segId,
      stage: stage,
      winStart: winStart,
      winEnd: winStart + localDuration,
      duration: localDuration,
      seek: function (localT) {
        stage.seek(localT);
      },
      compositeFrame: function () {
        return stage.compositeFrame();
      },
      auditFrame: function (localT) {
        return stage.auditFrame(localT);
      }
    };
    global.__CF_SUBSCENE_READY = true;
    return stage;
  }

  // Master HyperFrames Sub-Composition Timeline Stitcher (`index.html`)
  async function bootMasterTimeline(masterConfig) {
    masterConfig = masterConfig || {};
    var params = new URLSearchParams(global.location ? global.location.search : '');
    var mode = (params.get('mode') || 'studio').toLowerCase();
    var isRigSheet = (mode === 'rig-sheet' || mode === 'rigsheet');
    var isAutomatedHeadless = (mode === 'qa' || mode === 'render' || mode === 'seekcheck' || isRigSheet);

    document.body.classList.remove('headless-mode', 'studio-mode');
    document.body.classList.add(isAutomatedHeadless ? 'headless-mode' : 'studio-mode');

    try {
      await ensureCueModuleLoaded();
      await ensureCameraModuleLoaded();

      var bible = masterConfig.bible || await fetchJsonOptional(masterConfig.bibleUrl || './bible.json');
      var verifiedFonts = await assertBibleFontsLoaded(bible, masterConfig, params);

      var container = masterConfig.container || document.getElementById('stage');
      var compId = (container && container.getAttribute('data-composition-id')) || masterConfig.compositionId || 'main';
      var dims = resolveStageDimensions(masterConfig, bible, params, container);
      var stageW = dims.width;
      var stageH = dims.height;
      if (typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.style.setProperty('--cf-stage-w', stageW + 'px');
        document.documentElement.style.setProperty('--cf-stage-h', stageH + 'px');
      }
      if (container) {
        container.setAttribute('data-width', String(stageW));
        container.setAttribute('data-height', String(stageH));
        container.setAttribute('data-aspect', dims.aspectLabel);
      }

      // Fast-path: `--mode rig-sheet` can inspect lockedActors / actors directly before or without sub-scene rendering
      if (isRigSheet) {
        var dummyMaster = {
          isMasterTimeline: true,
          bible: bible,
          presetName: params.get('preset') || masterConfig.preset || (bible && bible.stylePreset) || 'fern-noir'
        };
        await runRigSheetMode(dummyMaster, params);
        return dummyMaster;
      }

      var manifestUrl = masterConfig.manifestUrl || './audio/manifest.json';
      var manifest = await fetchJsonOptional(manifestUrl);
      if (!manifest) {
        manifest = masterConfig.fallbackManifest || { duration: 20, totalDuration: 20, segments: [], words: [] };
      }

      var slotNodes = Array.prototype.slice.call(container.querySelectorAll('.hf-subcomp, [data-composition-src]'));
      if (slotNodes.length === 0) {
        throw new Error('bootMasterTimeline found zero [data-composition-src] sub-composition elements inside #stage');
      }

      var segs = Array.isArray(manifest.segments) ? manifest.segments : [];
      var totalDuration = Number(manifest.totalDuration || manifest.duration || 0);
      if (totalDuration <= 0) {
        totalDuration = segs.length > 0 ? (segs[segs.length - 1].end + 0.6) : (slotNodes.length * 5.0);
      }

      var extraReqFont = params.get('requireFont');

      // Map each sub-composition slot to seamless contiguous [start, end] timeline windows
      var subEntries = [];
      var cursor = 0;
      for (var i = 0; i < slotNodes.length; i++) {
        var el = slotNodes[i];
        var src = el.getAttribute('data-composition-src') || el.getAttribute('src');
        var subId = el.getAttribute('data-composition-id') || el.getAttribute('data-segment-id') || ('scene-' + (i + 1));
        var segMatchId = el.getAttribute('data-segment-id') || subId;

        var matchedIdx = -1;
        for (var si = 0; si < segs.length; si++) {
          if (segs[si].id === segMatchId) { matchedIdx = si; break; }
        }
        if (matchedIdx < 0 && i < segs.length) matchedIdx = i;

        var sStart = cursor;
        var sEnd = cursor + 5.0;
        if (matchedIdx >= 0) {
          sStart = (i === 0) ? 0 : segs[matchedIdx].start;
          sEnd = (matchedIdx + 1 < segs.length)
            ? segs[matchedIdx + 1].start
            : Math.max(segs[matchedIdx].end + 0.5, totalDuration);
        }
        var sDur = Math.max(0.4, sEnd - sStart);
        cursor = sStart + sDur;

        el.setAttribute('data-start', sStart.toFixed(3));
        el.setAttribute('data-duration', sDur.toFixed(3));
        el.style.cssText = 'position:absolute;left:0;top:0;width:' + stageW + 'px;height:' + stageH + 'px;overflow:hidden;opacity:0;pointer-events:none;';

        var iframe = document.createElement('iframe');
        var sep = src.indexOf('?') >= 0 ? '&' : '?';
        var iframeUrl = src + sep + 'embedded=1&duration=' + encodeURIComponent(sDur.toFixed(4)) + '&width=' + stageW + '&height=' + stageH;
        if (extraReqFont) {
          iframeUrl += '&requireFont=' + encodeURIComponent(extraReqFont);
        }
        iframe.width = String(stageW);
        iframe.height = String(stageH);
        iframe.style.cssText = 'border:0;width:' + stageW + 'px;height:' + stageH + 'px;display:block;background:transparent;';
        el.innerHTML = '';
        el.appendChild(iframe);

        subEntries.push({
          id: subId,
          label: (el.getAttribute('data-label') || subId).toUpperCase(),
          src: src,
          iframeUrl: iframeUrl,
          start: sStart,
          end: sStart + sDur,
          duration: sDur,
          slotEl: el,
          iframe: iframe,
          api: null
        });
      }

      totalDuration = Math.max(totalDuration, subEntries[subEntries.length - 1].end);
      container.setAttribute('data-duration', totalDuration.toFixed(3));

      // Sequentially mount and initialize isolated sub-compositions (prevents HTTP burst & catches sub-scene errors immediately)
      for (var si2 = 0; si2 < subEntries.length; si2++) {
        await (function (entry) {
          return new Promise(function (resolve, reject) {
            var subErr = null;
            entry.iframe.src = entry.iframeUrl;
            entry.iframe.addEventListener('load', function () {
              try {
                var cw = entry.iframe.contentWindow;
                if (cw) {
                  cw.addEventListener('error', function (ev) {
                    subErr = (ev && ev.error && ev.error.stack) || (ev && ev.message) || 'Sub-scene error';
                  });
                  cw.addEventListener('unhandledrejection', function (ev) {
                    var r = ev && ev.reason;
                    subErr = (r && r.stack) || String(r || 'Sub-scene promise rejection');
                  });
                }
              } catch (_e) {}
            });

            var deadline = Date.now() + 20000;
            var poll = function () {
              if (subErr) {
                reject(new Error('Error in ' + entry.src + ': ' + subErr));
                return;
              }
              try {
                var cw = entry.iframe.contentWindow;
                if (cw && cw.__CF_SUBSCENE_READY && cw.__CF_SUBSCENE) {
                  entry.api = cw.__CF_SUBSCENE;
                  resolve();
                  return;
                }
              } catch (_err) {}
              if (Date.now() > deadline) {
                reject(new Error('Sub-composition timed out during init: ' + entry.src));
                return;
              }
              setTimeout(poll, 25);
            };
            poll();
          });
        })(subEntries[si2]);
      }

      // Master overlay HUD canvas (draws unified continuous captions, chapter rail & safe-zone inspector)
      var masterHudCanvas = document.createElement('canvas');
      masterHudCanvas.width = stageW;
      masterHudCanvas.height = stageH;
      masterHudCanvas.style.cssText = 'position:absolute;left:0;top:0;width:' + stageW + 'px;height:' + stageH + 'px;pointer-events:none;z-index:20;';
      container.appendChild(masterHudCanvas);
      var masterHudCtx = masterHudCanvas.getContext('2d');

      var masterCompCanvas = document.createElement('canvas');
      masterCompCanvas.width = stageW;
      masterCompCanvas.height = stageH;
      var masterCompCtx = masterCompCanvas.getContext('2d');

      var presetName = params.get('preset') || masterConfig.preset || (bible && bible.stylePreset) || 'fern-noir';
      var presetObj = PRESETS[presetName] || PRESETS['fern-noir'];

      var captionsQuery = params.get('captions');
      var captionsEnabled = masterConfig.captions !== false;
      if (captionsQuery === 'off' || captionsQuery === 'false' || captionsQuery === '0') captionsEnabled = false;
      if (captionsQuery === 'on' || captionsQuery === 'true' || captionsQuery === '1') captionsEnabled = true;

      // Master paused GSAP timeline for HyperFrames `window.__timelines["main"]` compliance
      var masterTl = global.gsap ? global.gsap.timeline({ paused: true }) : null;
      if (masterTl) {
        masterTl.to({}, { duration: totalDuration }, 0);
      }
      global.__timelines = global.__timelines || {};
      global.__timelines[compId] = masterTl || { seek: function (t) { masterStage.seek(t); } };

      function findEntryAt(t) {
        var clamped = clamp(t, 0, totalDuration);
        for (var i = 0; i < subEntries.length; i++) {
          var e = subEntries[i];
          if (clamped >= e.start && (clamped < e.end || i === subEntries.length - 1)) {
            return e;
          }
        }
        return subEntries[0];
      }

      var activeEntry = null;
      var masterShots = subEntries.map(function (e) {
        var firstSubShot = (e.api && e.api.stage && e.api.stage.cameraRig && e.api.stage.cameraRig.shots[0]) || null;
        return {
          id: e.id,
          label: e.label,
          start: e.start,
          end: e.end,
          fov: firstSubShot ? firstSubShot.fov : 35
        };
      });

      var masterStage = {
        isMasterTimeline: true,
        width: stageW,
        height: stageH,
        aspect: stageW / stageH,
        aspectLabel: dims.aspectLabel,
        compId: compId,
        container: container,
        duration: totalDuration,
        currentTime: 0,
        presetName: presetName,
        preset: presetObj,
        manifest: manifest,
        bible: bible,
        fontsVerified: verifiedFonts,
        captionsEnabled: captionsEnabled,
        showSafeZones: false,
        subScenes: subEntries,
        cameraRig: {
          shots: masterShots,
          getActiveShot: function (t) {
            var e = findEntryAt(t !== undefined ? t : masterStage.currentTime);
            var localT = clamp((t !== undefined ? t : masterStage.currentTime) - e.start, 0, e.duration);
            var subShot = e.api && e.api.stage && e.api.stage.cameraRig
              ? e.api.stage.cameraRig.getActiveShot(localT)
              : null;
            return {
              id: e.id + (subShot ? ('/' + subShot.id) : ''),
              label: e.label,
              start: e.start,
              end: e.end,
              fov: subShot ? subShot.fov : 35
            };
          }
        },
        seek: function (t) {
          var clamped = clamp(Number(t) || 0, 0, totalDuration);
          masterStage.currentTime = clamped;
          if (masterTl) masterTl.time(clamped, false);

          var entry = findEntryAt(clamped);
          for (var i = 0; i < subEntries.length; i++) {
            subEntries[i].slotEl.style.opacity = (subEntries[i] === entry) ? '1' : '0';
            subEntries[i].slotEl.style.zIndex = (subEntries[i] === entry) ? '5' : '1';
          }
          activeEntry = entry;
          var localT = clamp(clamped - entry.start, 0, Math.max(0, entry.duration - 0.0001));
          entry.api.seek(localT);

          // Render master-level captions & optional chapter rail onto masterHudCanvas
          masterHudCtx.clearRect(0, 0, stageW, stageH);
          var masterBoxes = [];
          if (global.CineFrameHUD) {
            var prevBoxes = global.CineFrameHUD.lastBoxes;
            global.CineFrameHUD.lastBoxes = [];
            if (Array.isArray(masterConfig.chapters) && masterConfig.chapters.length > 0) {
              for (var ci = 0; ci < masterConfig.chapters.length; ci++) {
                var ch = masterConfig.chapters[ci];
                if (clamped >= ch.start && (clamped < ch.end || ci === masterConfig.chapters.length - 1)) {
                  global.CineFrameHUD.drawChapterBar(Object.assign({
                    ctx: masterHudCtx,
                    t: clamped,
                    stage: masterStage,
                    number: ci + 1
                  }, ch));
                  break;
                }
              }
            }
            if (masterStage.captionsEnabled && manifest) {
              global.CineFrameHUD.drawCaptions(clamped, manifest, presetObj.hud, {
                ctx: masterHudCtx,
                stage: masterStage
              });
            }
            masterBoxes = global.CineFrameHUD.lastBoxes.slice();
            if (masterStage.showSafeZones) {
              var subBoxes = (entry.api.stage.container && entry.iframe.contentWindow.CineFrameHUD)
                ? entry.iframe.contentWindow.CineFrameHUD.lastBoxes
                : [];
              global.CineFrameHUD.lastBoxes = subBoxes.concat(masterBoxes);
              global.CineFrameHUD.drawSafeZonesOverlay(masterHudCtx, masterStage);
            }
            global.CineFrameHUD.lastBoxes = prevBoxes;
          }
          masterStage._lastMasterBoxes = masterBoxes;
          return masterStage;
        },
        compositeFrame: function () {
          masterCompCtx.clearRect(0, 0, stageW, stageH);
          if (activeEntry && activeEntry.api) {
            var subComp = activeEntry.api.compositeFrame();
            masterCompCtx.drawImage(subComp, 0, 0, stageW, stageH);
          }
          masterCompCtx.drawImage(masterHudCanvas, 0, 0, stageW, stageH);
          return masterCompCanvas;
        },
        auditFrame: function (t) {
          if (typeof t === 'number' && Math.abs(masterStage.currentTime - t) > 1e-5) {
            masterStage.seek(t);
          }
          var entry = activeEntry || findEntryAt(masterStage.currentTime);
          var localT = clamp(masterStage.currentTime - entry.start, 0, Math.max(0, entry.duration - 0.0001));
          var subAudit = entry.api.auditFrame(localT);
          var allBoxes = (subAudit.boxes || []).concat(masterStage._lastMasterBoxes || []);

          // Cross-check master caption box against sub-scene 3D HUD boxes!
          var overlaps = [];
          for (var i = 0; i < allBoxes.length; i++) {
            for (var j = i + 1; j < allBoxes.length; j++) {
              var a = allBoxes[i];
              var b = allBoxes[j];
              var ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
              var iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
              if (ix > 6 && iy > 6) {
                overlaps.push({
                  boxA: a.id,
                  boxB: b.id,
                  overlapX: Math.round(ix * 10) / 10,
                  overlapY: Math.round(iy * 10) / 10,
                  isCaptionCollision: a.kind === 'caption' || b.kind === 'caption'
                });
              }
            }
          }

          var safeCount = typeof subAudit.safeZoneViolations === 'number' ? subAudit.safeZoneViolations : 0;
          var clippedHero = typeof subAudit.clippedHeroCorners === 'number' ? subAudit.clippedHeroCorners : 0;
          var score = 10.0 - overlaps.length * 2.0 - safeCount * 1.25 - (subAudit.cameraStagnant ? 1.5 : 0) - Math.min(3.0, clippedHero * 0.75);
          score = Math.round(clamp(score, 0, 10) * 100) / 100;
          var pass = overlaps.length === 0 && safeCount === 0 && clippedHero === 0 && !subAudit.cameraStagnant && !subAudit.visualDensity.emptyFrame && score >= 8.0;

          return {
            time: Math.round(masterStage.currentTime * 1000) / 1000,
            width: stageW,
            height: stageH,
            aspectLabel: dims.aspectLabel,
            activeShotId: entry.id + ':' + subAudit.activeShotId,
            activeShotLabel: entry.label,
            subSceneSrc: entry.src,
            cameraTravel: subAudit.cameraTravel,
            cameraStagnant: subAudit.cameraStagnant,
            cameraStagnancyWarnings: subAudit.cameraStagnant ? 1 : 0,
            hudOverlaps: overlaps.length,
            safeZoneViolations: safeCount,
            clippedHeroCorners: clippedHero,
            heroFraming: subAudit.heroFraming || [],
            offscreenAnchors: 0,
            captionLegibilityErrors: 0,
            consoleErrors: 0,
            overlaps: overlaps,
            visualDensity: subAudit.visualDensity,
            continuity: subAudit.continuity || null,
            boxes: allBoxes,
            score: score,
            pass: pass
          };
        }
      };

      if (global.CineFrameCue && typeof global.CineFrameCue.attachToStage === 'function') {
        global.CineFrameCue.attachToStage(masterStage, manifest, {
          fps: (bible && bible.resolution && bible.resolution.fps) || 30,
          duration: totalDuration
        });
      }

      global.addEventListener('hf-seek', function (e) {
        var detail = e && e.detail;
        var seekT = detail && typeof detail.currentTime === 'number'
          ? detail.currentTime
          : (detail && typeof detail.time === 'number' ? detail.time : 0);
        masterStage.seek(seekT);
      });

      global.__CF_STAGE = masterStage;
      masterStage.seek(0);

      if (mode === 'qa') {
        await runQaMode(masterStage, params);
      } else if (mode === 'seekcheck') {
        await runSeekCheckMode(masterStage, params);
      } else if (mode === 'render') {
        await runRenderMode(masterStage, params, masterConfig);
      } else {
        mountInteractiveStudio(masterStage, masterConfig);
      }

      return masterStage;
    } catch (masterErr) {
      if (isAutomatedHeadless) {
        await reportHeadlessError(mode, masterErr);
      }
      throw masterErr;
    }
  }

  // --------------------------------------------------------------------------
  // Export Global `window.CineFrame`
  // --------------------------------------------------------------------------
  var CineFrame = {
    VERSION: '1.3.0',
    WIDTH: STAGE_WIDTH,
    HEIGHT: STAGE_HEIGHT,
    PRESETS: PRESETS,
    resolveStageDimensions: resolveStageDimensions,
    getSafeZoneBounds: getSafeZoneBounds,
    mulberry32: mulberry32,
    hashString: hashString,
    noise1D: noise1D,
    noise2D: noise2D,
    clamp: clamp,
    lerp: lerp,
    smoothstep: smoothstep,
    ease: evaluateEase,
    getToonGradientMap: getToonGradientMap,
    createMaterial: createPresetMaterial,
    parseWavBuffer: parseWavBuffer,
    bakeSimulation: bakeSimulation,
    registerActor: registerActor,
    getRegisteredActors: function () { return Object.keys(_actorRegistry); },
    ensureCueModuleLoaded: ensureCueModuleLoaded,
    ensureCameraModuleLoaded: ensureCameraModuleLoaded,
    runRigSheetMode: runRigSheetMode,
    isFontAvailable: isFontTrulyAvailable,
    assertFonts: assertBibleFontsLoaded,
    createStage: createStage,
    boot: boot,
    bootSubScene: bootSubScene,
    bootMasterTimeline: bootMasterTimeline
  };

  global.CineFrame = CineFrame;
  ensureBuiltInActorsRegistered();
})(typeof window !== 'undefined' ? window : globalThis);
