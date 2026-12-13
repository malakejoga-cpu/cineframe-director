/* ==========================================================================
   CineFrame Director — Deterministic 3D Camera Choreography Engine
   (`engine/cineframe-camera.js`)
   - Real-lens presets (`24mm`, `35mm`, `50mm`, `85mm`) mapped to vertical FOV
     and metre-scale staging across both `16:9` (1920x1080) and `9:16` (1080x1920).
   - Exact 8-corner perspective frustum auto-framing (`fitSubject(box3, padding)`).
   - Named `hf-seek` deterministic `f(t)` shot primitives: `establishing`, `pushIn`,
     `pullBack`, `orbitReveal`, `dollyTrack`, `macroCutaway`, `rackFocus`.
   - Analytical causal-kernel damped `lookAt` tracking & seeded breathing drift.
   - Cross-scene `cameraContinuity` (default lens mm, horizon, exposure, tone-mapping,
     Planckian Kelvin key/fill colour temperatures).
   ========================================================================== */
(function (global) {
  'use strict';

  var DEG2RAD = Math.PI / 180;
  var RAD2DEG = 180 / Math.PI;

  // Full-frame 16:9 cinema sensor gate (36.0mm x 20.25mm)
  var SENSOR_WIDTH_MM = 36.0;
  var SENSOR_HEIGHT_16_9_MM = 20.25;

  var LENS_PRESETS_MM = {
    '24mm': { mm: 24, role: 'Wide environmental & architectural establishing', defaultPad: 0.22, handheld: 0.022 },
    '35mm': { mm: 35, role: 'Documentary medium-wide tracking & human context', defaultPad: 0.20, handheld: 0.020 },
    '50mm': { mm: 50, role: 'Natural human-eye two-subject & turnaround framing', defaultPad: 0.18, handheld: 0.016 },
    '85mm': { mm: 85, role: 'Telephoto compression & forensic macro cutaway', defaultPad: 0.16, handheld: 0.010 }
  };

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function lerp(a, b, u) {
    return a + (b - a) * u;
  }

  function hashSeed(str) {
    if (global.CineFrame && typeof global.CineFrame.hashString === 'function') {
      return global.CineFrame.hashString(str);
    }
    var s = String(str || 'camera');
    var h = 2166136261 >>> 0;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) || 1;
  }

  function seededNoise1D(t, seed) {
    if (global.CineFrame && typeof global.CineFrame.noise1D === 'function') {
      return global.CineFrame.noise1D(t, seed);
    }
    return Math.sin(t * 1.37 + (seed % 97)) * 0.65 + Math.cos(t * 2.71 + (seed % 53)) * 0.35;
  }

  function evalEase(name, rawU) {
    var u = clamp(rawU, 0, 1);
    if (!name || name === 'linear') return u;
    switch (name) {
      case 'cubic.out':
      case 'power3.out':
        return 1 - Math.pow(1 - u, 3);
      case 'cubic.in':
      case 'power3.in':
        return u * u * u;
      case 'cubic.inOut':
      case 'power3.inOut':
        return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) * 0.5;
      case 'expo.out':
        return u === 1 ? 1 : 1 - Math.pow(2, -10 * u);
      case 'expo.inOut':
        if (u === 0 || u === 1) return u;
        return u < 0.5 ? Math.pow(2, 20 * u - 10) * 0.5 : (2 - Math.pow(2, -20 * u + 10)) * 0.5;
      case 'sine.inOut':
        return -(Math.cos(Math.PI * u) - 1) * 0.5;
      default:
        if (global.CineFrame && typeof global.CineFrame.ease === 'function') {
          return global.CineFrame.ease(name, u);
        }
        return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) * 0.5;
    }
  }

  /**
   * Converts physical focal length in mm (`24`, `35`, `50`, `85`, or string `'35mm'`)
   * to vertical field-of-view in degrees. For `9:16` vertical Shorts (`aspect < 1`),
   * scales vertical sensor gate slightly (`1.28x`) so wide shots retain natural depth
   * while `fitSubject` guarantees exact horizontal & vertical bounding-box clearance.
   */
  function parseLensMm(lensSpec, fallbackMm) {
    if (typeof lensSpec === 'number' && isFinite(lensSpec) && lensSpec > 4) {
      return lensSpec;
    }
    if (typeof lensSpec === 'string') {
      var m = lensSpec.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(?:mm)?$/);
      if (m) return parseFloat(m[1]);
      if (LENS_PRESETS_MM[lensSpec.toLowerCase()]) return LENS_PRESETS_MM[lensSpec.toLowerCase()].mm;
    }
    return fallbackMm || 35;
  }

  function lensToVerticalFov(lensMmOrSpec, aspect) {
    var mm = clamp(parseLensMm(lensMmOrSpec, 35), 10, 200);
    var asp = (typeof aspect === 'number' && aspect > 0.1) ? aspect : (16 / 9);
    var effSensorH = asp < 1.0 ? (SENSOR_HEIGHT_16_9_MM * 1.28) : SENSOR_HEIGHT_16_9_MM;
    var fovRad = 2.0 * Math.atan(effSensorH / (2.0 * mm));
    return Math.round(fovRad * RAD2DEG * 1000) / 1000;
  }

  /**
   * Converts colour temperature in Kelvin (`1800K` .. `12000K`) to `{ r, g, b, hex }`
   * for cross-scene key/fill lighting continuity.
   */
  function kelvinToColor(kelvin) {
    var temp = clamp(Number(kelvin) || 5600, 1500, 15000) / 100.0;
    var r, g, b;

    if (temp <= 66) {
      r = 255;
      g = 99.4708025861 * Math.log(temp) - 161.1195681661;
      b = temp <= 19 ? 0 : (138.5177312231 * Math.log(temp - 10) - 305.0447927307);
    } else {
      r = 329.698727446 * Math.pow(temp - 60, -0.1332047592);
      g = 288.1221695283 * Math.pow(temp - 60, -0.0755148492);
      b = 255;
    }

    var ri = Math.round(clamp(r, 0, 255));
    var gi = Math.round(clamp(g, 0, 255));
    var bi = Math.round(clamp(b, 0, 255));
    var hexNum = (ri << 16) | (gi << 8) | bi;
    return {
      r: ri / 255,
      g: gi / 255,
      b: bi / 255,
      rgb255: [ri, gi, bi],
      hexNumber: hexNum,
      hex: '#' + ('000000' + hexNum.toString(16)).slice(-6)
    };
  }

  /**
   * Resolves a `THREE.Box3` in world metres from a `Box3`, `Object3D`, actor wrapper
   * (`{ group }` / `{ root }`), `{ min, max }`, or an Array of subjects.
   */
  function resolveWorldBox3(subject) {
    var THREE = global.THREE;
    if (!THREE) throw new Error('THREE is required by CineFrameCamera.resolveWorldBox3');

    var box = new THREE.Box3();
    function expandFromItem(item) {
      if (!item) return;
      if (item.isBox3) {
        box.union(item);
      } else if (Array.isArray(item)) {
        for (var i = 0; i < item.length; i++) expandFromItem(item[i]);
      } else if (typeof item.getBounds === 'function') {
        var b = item.getBounds();
        if (b && b.isBox3) box.union(b);
      } else if (item.isObject3D) {
        item.updateWorldMatrix(true, true);
        box.expandByObject(item);
      } else if (item.group && item.group.isObject3D) {
        item.group.updateWorldMatrix(true, true);
        box.expandByObject(item.group);
      } else if (item.root && item.root.isObject3D) {
        item.root.updateWorldMatrix(true, true);
        box.expandByObject(item.root);
      } else if (item.min && item.max) {
        box.union(new THREE.Box3(
          new THREE.Vector3(item.min.x, item.min.y, item.min.z),
          new THREE.Vector3(item.max.x, item.max.y, item.max.z)
        ));
      }
    }

    expandFromItem(subject);

    if (box.isEmpty()) {
      box.set(new THREE.Vector3(-0.6, 0, -0.6), new THREE.Vector3(0.6, 1.8, 0.6));
    }
    return box;
  }

  /**
   * Mathematical Auto-Framing (`fitSubject(subjectOrBox3, paddingOrOpts)`):
   * Uses exact perspective frustum geometry:
   *   halfHeight = Math.tan(fovRad / 2) * distance
   *   halfWidth  = Math.tan(fovRad / 2) * distance * aspect
   * across all 8 3D bounding-box corners projected onto the camera's view basis
   * (including front-corner foreshortening depth `bz` and bottom caption safe margin)
   * so hero geometry is NEVER clipped in either `16:9` or `9:16`.
   */
  function fitSubject(subjectOrBox3, paddingOrOpts, stageOrCamera) {
    var THREE = global.THREE;
    var opts = (typeof paddingOrOpts === 'number')
      ? { padding: paddingOrOpts }
      : (paddingOrOpts || {});

    var rawPad = opts.padding !== undefined ? Number(opts.padding) : 0.22;
    // Accept either fractional margin (`0.20` -> `1.20x`) or direct multiplier (`1.25` -> `1.25x`)
    var padFactor = rawPad < 1.0 ? (1.0 + Math.max(0.04, rawPad)) : rawPad;

    var aspect = opts.aspect ||
      (stageOrCamera && stageOrCamera.width && stageOrCamera.height ? (stageOrCamera.width / stageOrCamera.height) : null) ||
      (stageOrCamera && stageOrCamera.isCamera && stageOrCamera.aspect ? stageOrCamera.aspect : (16 / 9));

    var vFovDeg = opts.fov ||
      (opts.lensMm ? lensToVerticalFov(opts.lensMm, aspect) : null) ||
      (stageOrCamera && stageOrCamera.camera && stageOrCamera.camera.fov) ||
      (stageOrCamera && stageOrCamera.isCamera && stageOrCamera.fov) ||
      lensToVerticalFov(35, aspect);

    // Reserve extra vertical clearance when bottom captions / Shorts UI chrome are active
    var reserveBottom = opts.reserveBottomRatio !== undefined
      ? opts.reserveBottomRatio
      : (aspect < 1.0 ? 0.16 : 0.10);

    var azRad = ((opts.azimuthDeg !== undefined ? opts.azimuthDeg : 28) * DEG2RAD);
    var elRad = clamp((opts.elevationDeg !== undefined ? opts.elevationDeg : 15), -82, 82) * DEG2RAD;

    // Unit vector from target center -> camera position
    var backDir = new THREE.Vector3(
      Math.cos(elRad) * Math.sin(azRad),
      Math.sin(elRad),
      Math.cos(elRad) * Math.cos(azRad)
    ).normalize();

    var worldUp = new THREE.Vector3(0, 1, 0);
    var rightDir = new THREE.Vector3().crossVectors(worldUp, backDir);
    if (rightDir.lengthSq() < 1e-6) {
      rightDir.set(1, 0, 0);
    } else {
      rightDir.normalize();
    }
    var camUpDir = new THREE.Vector3().crossVectors(backDir, rightDir).normalize();

    var box = resolveWorldBox3(subjectOrBox3);
    var center = box.getCenter(new THREE.Vector3());
    var size = box.getSize(new THREE.Vector3());

    var corners = [
      new THREE.Vector3(box.min.x, box.min.y, box.min.z),
      new THREE.Vector3(box.max.x, box.min.y, box.min.z),
      new THREE.Vector3(box.min.x, box.max.y, box.min.z),
      new THREE.Vector3(box.max.x, box.max.y, box.min.z),
      new THREE.Vector3(box.min.x, box.min.y, box.max.z),
      new THREE.Vector3(box.max.x, box.min.y, box.max.z),
      new THREE.Vector3(box.min.x, box.max.y, box.max.z),
      new THREE.Vector3(box.max.x, box.max.y, box.max.z)
    ];

    var fovRad = clamp(vFovDeg, 8, 120) * DEG2RAD;
    var tanHalfV = Math.max(0.05, Math.tan(fovRad * 0.5));
    var tanHalfH = tanHalfV * aspect;
    // Effective usable vertical half-tangent accounting for bottom caption strip
    var effTanHalfV = tanHalfV * Math.max(0.55, 1.0 - reserveBottom);

    var requiredDist = 0.35;
    var rel = new THREE.Vector3();
    for (var i = 0; i < 8; i++) {
      rel.subVectors(corners[i], center);
      var rx = Math.abs(rel.dot(rightDir));
      var uy = Math.abs(rel.dot(camUpDir));
      var bz = rel.dot(backDir); // depth toward camera

      // halfWidth = Math.tan(fovRad / 2) * (D - bz) * aspect >= rx * padFactor
      var dHoriz = bz + (rx * padFactor) / Math.max(1e-4, tanHalfH);
      // halfHeight = effTanHalfV * (D - bz) >= uy * padFactor
      var dVert = bz + (uy * padFactor) / Math.max(1e-4, effTanHalfV);

      if (dHoriz > requiredDist) requiredDist = dHoriz;
      if (dVert > requiredDist) requiredDist = dVert;
    }

    // Subtle vertical framing bias so subject sits slightly above bottom caption strip
    var targetBiasY = -size.y * (reserveBottom * 0.28);
    var lookTarget = center.clone().addScaledVector(camUpDir, targetBiasY);
    var camPos = lookTarget.clone().addScaledVector(backDir, requiredDist);

    var halfHeightAtCenter = tanHalfV * requiredDist;
    var halfWidthAtCenter = halfHeightAtCenter * aspect;

    return {
      box3: box,
      center: [center.x, center.y, center.z],
      size: [size.x, size.y, size.z],
      target: [lookTarget.x, lookTarget.y, lookTarget.z],
      position: [camPos.x, camPos.y, camPos.z],
      distance: Math.round(requiredDist * 10000) / 10000,
      fov: vFovDeg,
      aspect: aspect,
      halfWidth: Math.round(halfWidthAtCenter * 10000) / 10000,
      halfHeight: Math.round(halfHeightAtCenter * 10000) / 10000,
      azimuthDeg: opts.azimuthDeg !== undefined ? opts.azimuthDeg : 28,
      elevationDeg: opts.elevationDeg !== undefined ? opts.elevationDeg : 15,
      paddingFactor: padFactor
    };
  }

  /**
   * Verifies that all 8 world-space bounding-box corners of `subject` project strictly inside
   * `[marginPx .. width-marginPx] x [marginPx .. height-marginPx]` on the active camera.
   */
  function auditSubjectFraming(stage, subject, marginPx) {
    var THREE = global.THREE;
    var margin = marginPx !== undefined ? marginPx : 12;
    var W = (stage && stage.width) || 1920;
    var H = (stage && stage.height) || 1080;
    var cam = stage && stage.camera;
    if (!cam) return { inFrustum: false, clippedCorners: 8, minEdgeMarginPx: -999 };

    cam.updateMatrixWorld(true);
    cam.updateProjectionMatrix();

    var box = resolveWorldBox3(subject);
    var corners = [
      new THREE.Vector3(box.min.x, box.min.y, box.min.z),
      new THREE.Vector3(box.max.x, box.min.y, box.min.z),
      new THREE.Vector3(box.min.x, box.max.y, box.min.z),
      new THREE.Vector3(box.max.x, box.max.y, box.min.z),
      new THREE.Vector3(box.min.x, box.min.y, box.max.z),
      new THREE.Vector3(box.max.x, box.min.y, box.max.z),
      new THREE.Vector3(box.min.x, box.max.y, box.max.z),
      new THREE.Vector3(box.max.x, box.max.y, box.max.z)
    ];

    var clipped = 0;
    var minMargin = 999999;
    var minX = W, maxX = 0, minY = H, maxY = 0;

    for (var i = 0; i < 8; i++) {
      var p = corners[i].clone().project(cam);
      var sx = (p.x * 0.5 + 0.5) * W;
      var sy = (-p.y * 0.5 + 0.5) * H;
      if (sx < minX) minX = sx;
      if (sx > maxX) maxX = sx;
      if (sy < minY) minY = sy;
      if (sy > maxY) maxY = sy;

      var edgeDist = Math.min(sx, W - sx, sy, H - sy);
      if (edgeDist < minMargin) minMargin = edgeDist;
      if (p.z < -1 || p.z > 1 || edgeDist < margin) {
        clipped++;
      }
    }

    return {
      inFrustum: clipped === 0,
      clippedCorners: clipped,
      minEdgeMarginPx: Math.round(minMargin * 10) / 10,
      screenBounds: {
        x: Math.round(minX),
        y: Math.round(minY),
        w: Math.round(Math.max(0, maxX - minX)),
        h: Math.round(Math.max(0, maxY - minY))
      }
    };
  }

  // --------------------------------------------------------------------------
  // Deterministic Shot Choreographer (`createDirector(stage, opts)`)
  // --------------------------------------------------------------------------
  function createDirector(stage, directorOpts) {
    directorOpts = directorOpts || {};
    var THREE = global.THREE;
    var camera = stage.camera;
    var bible = stage.bible || directorOpts.bible || null;
    var cc = (bible && bible.cameraContinuity) || directorOpts.cameraContinuity || {};

    var aspect = (stage.width && stage.height) ? (stage.width / stage.height) : (16 / 9);
    var defaultLensMm = parseLensMm(cc.defaultLensMm || directorOpts.defaultLensMm || 35, 35);
    var maxRollDeg = typeof cc.maxRollDeg === 'number' ? cc.maxRollDeg : 3.0;
    var baseSeed = (stage.seed || directorOpts.seed || 202612) | 0;

    // Apply cross-scene camera & Kelvin lighting continuity from `bible.json`
    function applyContinuity(overrideCc) {
      var cfg = Object.assign({}, cc, overrideCc || {});
      if (stage.applyBibleContinuity && bible) {
        stage.applyBibleContinuity({ cameraContinuity: cfg });
      }
      if (cfg.defaultLensMm) {
        var dfov = lensToVerticalFov(cfg.defaultLensMm, aspect);
        camera.fov = dfov;
        camera.updateProjectionMatrix();
      }
      if (stage.lights) {
        if (cfg.kelvinKey && stage.lights.key) {
          var kKey = kelvinToColor(cfg.kelvinKey);
          stage.lights.key.color.setRGB(kKey.r, kKey.g, kKey.b);
        }
        if (cfg.kelvinFill && stage.lights.fill) {
          var kFill = kelvinToColor(cfg.kelvinFill);
          stage.lights.fill.color.setRGB(kFill.r, kFill.g, kFill.b);
        }
        if (cfg.kelvinRim && stage.lights.rim) {
          var kRim = kelvinToColor(cfg.kelvinRim);
          stage.lights.rim.color.setRGB(kRim.r, kRim.g, kRim.b);
        }
      }
      return cfg;
    }

    applyContinuity();

    var _shots = [];
    var _activeShot = null;

    function buildPrimitiveEvaluator(rawSpec, idx) {
      var spec = Object.assign({}, rawSpec);
      var type = String(spec.type || spec.shotType || spec.primitive || 'establishing').trim();
      var start = typeof spec.start === 'number' ? spec.start : 0;
      var end = typeof spec.end === 'number' ? spec.end : stage.duration;
      var span = Math.max(0.001, end - start);

      var defaultMmForType = (
        type === 'establishing' ? 24 :
        type === 'macroCutaway' ? 85 :
        type === 'rackFocus' ? 85 :
        type === 'orbitReveal' ? 35 :
        type === 'dollyTrack' ? 35 : 50
      );
      var lensMm = parseLensMm(spec.lensMm || spec.lens || defaultMmForType, defaultLensMm);
      var presetMeta = LENS_PRESETS_MM[lensMm + 'mm'] || { defaultPad: 0.20, handheld: 0.016 };
      var baseFov = typeof spec.fov === 'number' ? spec.fov : lensToVerticalFov(lensMm, aspect);
      var endFov = typeof spec.toFov === 'number' ? spec.toFov : (spec.endLensMm ? lensToVerticalFov(spec.endLensMm, aspect) : baseFov);

      var pad = spec.fitPadding !== undefined ? spec.fitPadding : (spec.padding !== undefined ? spec.padding : presetMeta.defaultPad);
      var az0 = spec.azimuthDeg !== undefined ? spec.azimuthDeg : (spec.fromAzimuthDeg !== undefined ? spec.fromAzimuthDeg : 28);
      var el0 = spec.elevationDeg !== undefined ? spec.elevationDeg : (spec.fromElevationDeg !== undefined ? spec.fromElevationDeg : 16);

      var fitA = spec.subject
        ? fitSubject(spec.subject, {
            padding: pad,
            fov: baseFov,
            aspect: aspect,
            azimuthDeg: az0,
            elevationDeg: el0,
            reserveBottomRatio: spec.reserveBottomRatio
          }, stage)
        : null;

      var fitB = (spec.toSubject || spec.focusTargetB)
        ? fitSubject(spec.toSubject || spec.focusTargetB, {
            padding: spec.toPadding !== undefined ? spec.toPadding : pad,
            fov: endFov,
            aspect: aspect,
            azimuthDeg: spec.toAzimuthDeg !== undefined ? spec.toAzimuthDeg : az0,
            elevationDeg: spec.toElevationDeg !== undefined ? spec.toElevationDeg : el0,
            reserveBottomRatio: spec.reserveBottomRatio
          }, stage)
        : fitA;

      var baseTarget = spec.target || (fitA ? fitA.target : [0, 0.9, 0]);
      var baseDist = spec.distance || (fitA ? fitA.distance : 6.0);
      var easeName = spec.ease || (type === 'macroCutaway' || type === 'rackFocus' ? 'expo.out' : 'cubic.inOut');
      var dampingSec = spec.targetLagSec !== undefined ? clamp(spec.targetLagSec, 0, 0.45) : 0.11;
      var handheldAmp = spec.handheld !== undefined ? spec.handheld : presetMeta.handheld;
      var shotSeed = baseSeed + hashSeed(spec.id || (type + '-' + idx));
      var roll0 = clamp(spec.roll || 0, -maxRollDeg, maxRollDeg);
      var roll1 = clamp(spec.toRoll !== undefined ? spec.toRoll : roll0, -maxRollDeg, maxRollDeg);

      function sphericalOffset(dist, azDeg, elDeg) {
        var ar = azDeg * DEG2RAD;
        var er = clamp(elDeg, -84, 84) * DEG2RAD;
        return [
          Math.cos(er) * Math.sin(ar) * dist,
          Math.sin(er) * dist,
          Math.cos(er) * Math.cos(ar) * dist
        ];
      }

      // Pure analytical evaluation of instantaneous desired camera position & raw target at time tau
      function sampleRawKinematics(tau) {
        var rawU = clamp((tau - start) / span, 0, 1);
        var u = evalEase(easeName, rawU);
        var tx = baseTarget[0], ty = baseTarget[1], tz = baseTarget[2];
        var px, py, pz;
        var fov = lerp(baseFov, endFov, u);
        var focusDist = baseDist;

        if (type === 'establishing') {
          var estStartMul = spec.startDistFactor || 1.24;
          var estEndMul = spec.endDistFactor || 1.00;
          var dEst = baseDist * lerp(estStartMul, estEndMul, u);
          var azEst = lerp(az0 - 8, az0 + 4, u);
          var elEst = lerp(el0 + 9, el0, u);
          var offEst = sphericalOffset(dEst, azEst, elEst);
          px = tx + offEst[0]; py = ty + offEst[1]; pz = tz + offEst[2];
          focusDist = dEst;
        } else if (type === 'pushIn') {
          var pStart = spec.startDistFactor || 1.26;
          var pEnd = spec.endDistFactor || 0.92;
          var dPush = baseDist * lerp(pStart, pEnd, u);
          var azPush = lerp(az0, spec.toAzimuthDeg !== undefined ? spec.toAzimuthDeg : (az0 + 6), u);
          var elPush = lerp(el0, spec.toElevationDeg !== undefined ? spec.toElevationDeg : (el0 - 2), u);
          if (fitB && spec.toSubject) {
            tx = lerp(baseTarget[0], fitB.target[0], u);
            ty = lerp(baseTarget[1], fitB.target[1], u);
            tz = lerp(baseTarget[2], fitB.target[2], u);
          }
          var offPush = sphericalOffset(dPush, azPush, elPush);
          px = tx + offPush[0]; py = ty + offPush[1]; pz = tz + offPush[2];
          focusDist = dPush;
        } else if (type === 'pullBack') {
          var pbStart = spec.startDistFactor || 0.72;
          var pbEnd = spec.endDistFactor || 1.06;
          var dPull = baseDist * lerp(pbStart, pbEnd, u);
          var azPull = lerp(az0, spec.toAzimuthDeg !== undefined ? spec.toAzimuthDeg : (az0 - 8), u);
          var elPull = lerp(el0 - 3, el0 + 4, u);
          var offPull = sphericalOffset(dPull, azPull, elPull);
          px = tx + offPull[0]; py = ty + offPull[1]; pz = tz + offPull[2];
          focusDist = dPull;
        } else if (type === 'orbitReveal') {
          var azFrom = spec.fromAzimuthDeg !== undefined ? spec.fromAzimuthDeg : (az0 - 32);
          var azTo = spec.toAzimuthDeg !== undefined ? spec.toAzimuthDeg : (az0 + 36);
          var elFrom = spec.fromElevationDeg !== undefined ? spec.fromElevationDeg : (el0 + 4);
          var elTo = spec.toElevationDeg !== undefined ? spec.toElevationDeg : el0;
          var dOrb = baseDist * lerp(spec.startDistFactor || 1.05, spec.endDistFactor || 1.00, u);
          var offOrb = sphericalOffset(dOrb, lerp(azFrom, azTo, u), lerp(elFrom, elTo, u));
          px = tx + offOrb[0]; py = ty + offOrb[1]; pz = tz + offOrb[2];
          focusDist = dOrb;
        } else if (type === 'dollyTrack') {
          var trackVec = Array.isArray(spec.trackVector) ? spec.trackVector : [1.4, 0.0, 0.0];
          var sShift = (u - 0.5);
          tx = baseTarget[0] + trackVec[0] * sShift;
          ty = baseTarget[1] + trackVec[1] * sShift;
          tz = baseTarget[2] + trackVec[2] * sShift;
          var offTrk = sphericalOffset(baseDist, az0, el0);
          px = tx + offTrk[0]; py = ty + offTrk[1]; pz = tz + offTrk[2];
          focusDist = baseDist;
        } else if (type === 'macroCutaway') {
          var dMac = baseDist * lerp(spec.startDistFactor || 1.14, spec.endDistFactor || 1.00, u);
          var azMac = lerp(az0 - 5, az0 + 4, u);
          var offMac = sphericalOffset(dMac, azMac, el0);
          px = tx + offMac[0]; py = ty + offMac[1]; pz = tz + offMac[2];
          focusDist = dMac;
        } else if (type === 'rackFocus') {
          var rackCenter = spec.rackAt !== undefined ? spec.rackAt : (start + span * 0.45);
          var rackDur = Math.max(0.12, spec.rackDuration || 0.55);
          var rackU = evalEase('expo.inOut', clamp((tau - (rackCenter - rackDur * 0.5)) / rackDur, 0, 1));
          var targB = fitB ? fitB.target : (spec.toTarget || [baseTarget[0] + 1.0, baseTarget[1], baseTarget[2] - 1.5]);
          var distB = fitB ? fitB.distance : (baseDist * 0.95);
          tx = lerp(baseTarget[0], targB[0], rackU);
          ty = lerp(baseTarget[1], targB[1], rackU);
          tz = lerp(baseTarget[2], targB[2], rackU);
          var dRack = lerp(baseDist, distB, rackU);
          var offRack = sphericalOffset(dRack, lerp(az0, az0 + 5, u), el0);
          px = tx + offRack[0]; py = ty + offRack[1]; pz = tz + offRack[2];
          focusDist = dRack;
        } else {
          // Explicit fromPos/toPos fallback
          var fp = spec.fromPos || (fitA ? fitA.position : [0, 2, 6]);
          var tp = spec.toPos || fp;
          var ft = spec.fromTarget || baseTarget;
          var tt = spec.toTarget || ft;
          px = lerp(fp[0], tp[0], u);
          py = lerp(fp[1], tp[1], u);
          pz = lerp(fp[2], tp[2], u);
          tx = lerp(ft[0], tt[0], u);
          ty = lerp(ft[1], tt[1], u);
          tz = lerp(ft[2], tt[2], u);
        }

        return {
          pos: [px, py, pz],
          target: [tx, ty, tz],
          fov: fov,
          rollDeg: lerp(roll0, roll1, u),
          focusDistance: focusDist,
          u: u
        };
      }

      // Compute representative start/end positions for stage.auditFrame camera-stagnancy travel telemetry
      var kStart = sampleRawKinematics(start);
      var kEnd = sampleRawKinematics(end);

      return {
        id: spec.id || (type + '-' + (idx + 1)),
        label: (spec.label || (lensMm + 'MM ' + type.replace(/([A-Z])/g, ' $1'))).toUpperCase(),
        type: type,
        lensMm: lensMm,
        start: start,
        end: end,
        fov: baseFov,
        toFov: endFov,
        fromPos: kStart.pos,
        toPos: kEnd.pos,
        fromTarget: kStart.target,
        toTarget: kEnd.target,
        handheld: handheldAmp,
        seed: shotSeed,
        fit: fitA,
        evaluate: function (t) {
          var now = sampleRawKinematics(t);

          // Analytical 7-tap causal exponential lag kernel for decoupled damped `lookAt` tracking (100% stateless f(t)!)
          var dtx = now.target[0], dty = now.target[1], dtz = now.target[2];
          if (dampingSec > 0.002) {
            var taps = 7;
            var wSum = 0;
            var sx = 0, sy = 0, sz = 0;
            for (var k = 0; k < taps; k++) {
              var lagT = Math.max(start, t - (k / (taps - 1)) * dampingSec * 1.8);
              var w = Math.exp(-k * 0.55);
              var past = (k === 0) ? now : sampleRawKinematics(lagT);
              sx += past.target[0] * w;
              sy += past.target[1] * w;
              sz += past.target[2] * w;
              wSum += w;
            }
            dtx = sx / wSum;
            dty = sy / wSum;
            dtz = sz / wSum;
          }

          var px = now.pos[0], py = now.pos[1], pz = now.pos[2];
          var rollRad = now.rollDeg * DEG2RAD;

          // Deterministic seeded handheld / breathing micro-drift (zero Math.random!)
          if (handheldAmp > 0) {
            var sd = shotSeed & 0x7fffffff;
            var breathY = Math.sin(t * 1.35 + (sd % 17)) * handheldAmp * 0.45;
            px += seededNoise1D(t * 0.76, sd + 13) * handheldAmp;
            py += breathY + seededNoise1D(t * 1.04, sd + 31) * handheldAmp * 0.55;
            pz += seededNoise1D(t * 0.64, sd + 59) * handheldAmp * 0.80;
            dtx += seededNoise1D(t * 0.70, sd + 83) * handheldAmp * 0.26;
            dty += seededNoise1D(t * 0.92, sd + 107) * handheldAmp * 0.24;
            rollRad += seededNoise1D(t * 0.52, sd + 139) * handheldAmp * 0.035;
          }

          return {
            position: [px, py, pz],
            target: [dtx, dty, dtz],
            fov: now.fov,
            rollRad: rollRad,
            focusDistance: now.focusDistance,
            lensMm: lensMm,
            type: type
          };
        }
      };
    }

    function getShotAt(t) {
      if (!_shots.length) return null;
      for (var i = 0; i < _shots.length; i++) {
        if (t >= _shots[i].start && t < _shots[i].end) return _shots[i];
      }
      if (t < _shots[0].start) return _shots[0];
      return _shots[_shots.length - 1];
    }

    function updateAt(t) {
      var sh = getShotAt(t);
      _activeShot = sh;
      if (!sh) return null;
      var st = sh.evaluate(t);
      var targetAspect = (stage.width && stage.height) ? (stage.width / stage.height) : camera.aspect;
      if (Math.abs(camera.fov - st.fov) > 1e-4 || Math.abs(camera.aspect - targetAspect) > 1e-4) {
        camera.fov = st.fov;
        camera.aspect = targetAspect;
        camera.updateProjectionMatrix();
      }
      camera.position.set(st.position[0], st.position[1], st.position[2]);
      camera.up.set(0, 1, 0);
      camera.lookAt(st.target[0], st.target[1], st.target[2]);
      if (Math.abs(st.rollRad) > 1e-6) {
        camera.rotateZ(st.rollRad);
      }
      camera.userData.focusDistance = st.focusDistance;
      camera.userData.lensMm = st.lensMm;
      camera.userData.shotType = st.type;
      camera.updateMatrixWorld(true);
      return sh;
    }

    var director = {
      get shots() { return _shots; },
      get activeShot() { return _activeShot; },
      applyContinuity: applyContinuity,
      fitSubject: function (subj, opts) {
        return fitSubject(subj, opts, stage);
      },
      auditFraming: function (subj, marginPx) {
        return auditSubjectFraming(stage, subj, marginPx);
      },
      setChoreography: function (shotSpecs) {
        _shots = Array.isArray(shotSpecs) ? shotSpecs.map(buildPrimitiveEvaluator) : [];
        // Replace stage.cameraRig so stage.seek(t) & stage.auditFrame(t) use CineFrameCamera natively!
        stage.cameraRig = {
          get shots() { return _shots; },
          get activeShot() { return _activeShot; },
          get continuity() { return cc; },
          setContinuity: applyContinuity,
          setShots: function (sList) { return director.setChoreography(sList); },
          getActiveShot: getShotAt,
          update: updateAt
        };
        stage.cameraDirector = director;
        return _shots;
      },
      update: updateAt
    };

    stage.cameraDirector = director;
    return director;
  }

  var CineFrameCamera = {
    LENS_PRESETS: LENS_PRESETS_MM,
    parseLensMm: parseLensMm,
    lensToVerticalFov: lensToVerticalFov,
    kelvinToColor: kelvinToColor,
    resolveWorldBox3: resolveWorldBox3,
    fitSubject: fitSubject,
    auditSubjectFraming: auditSubjectFraming,
    createDirector: createDirector,
    attachToStage: createDirector
  };

  global.CineFrameCamera = CineFrameCamera;
})(typeof window !== 'undefined' ? window : globalThis);
