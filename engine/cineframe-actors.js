/* ==========================================================================
   CineFrame Director — Procedural Art-Directed 3D Documentary Actor Library
   100% Deterministic & Seekable | Multi-Part Articulated Rigs | Zero External Assets
   ========================================================================== */
(function (global) {
  'use strict';

  function getRNG(seed) {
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

  function noise2D(x, y, seed) {
    if (global.CineFrame && typeof global.CineFrame.noise2D === 'function') {
      return global.CineFrame.noise2D(x, y, seed);
    }
    return Math.sin(x * 0.35 + seed) * Math.cos(y * 0.35 - seed) * 0.5;
  }

  function makeMat(opts, stageOrPreset) {
    var presetName = 'fern-noir';
    if (typeof stageOrPreset === 'string') {
      presetName = stageOrPreset;
    } else if (stageOrPreset && stageOrPreset.presetName) {
      presetName = stageOrPreset.presetName;
    }
    if (global.CineFrame && typeof global.CineFrame.createMaterial === 'function') {
      return global.CineFrame.createMaterial(opts, presetName);
    }
    return new global.THREE.MeshStandardMaterial(opts);
  }

  function enableShadows(root, cast, receive) {
    root.traverse(function (obj) {
      if (obj.isMesh && !obj.userData.__noShadow) {
        obj.castShadow = cast !== false;
        obj.receiveShadow = receive !== false;
      }
    });
  }

  // Soft radial bokeh sprite texture for underwater marine snow / bioluminescence
  var _bokehSpriteTex = null;
  function getBokehSpriteTexture() {
    if (_bokehSpriteTex) return _bokehSpriteTex;
    var THREE = global.THREE;
    if (typeof document === 'undefined') return null;
    var c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    var ctx = c.getContext('2d');
    var g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
    g.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
    g.addColorStop(0.35, 'rgba(220, 245, 255, 0.72)');
    g.addColorStop(0.75, 'rgba(140, 210, 255, 0.18)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    _bokehSpriteTex = new THREE.CanvasTexture(c);
    return _bokehSpriteTex;
  }

  // Helper to build beveled extruded fin / plate shapes
  function createExtrudedFin(points2D, depth, bevelSize, mat) {
    var THREE = global.THREE;
    var shape = new THREE.Shape();
    shape.moveTo(points2D[0][0], points2D[0][1]);
    for (var i = 1; i < points2D.length; i++) {
      var pt = points2D[i];
      if (pt.length === 4) {
        shape.quadraticCurveTo(pt[0], pt[1], pt[2], pt[3]);
      } else {
        shape.lineTo(pt[0], pt[1]);
      }
    }
    shape.closePath();

    var geo = new THREE.ExtrudeGeometry(shape, {
      depth: depth,
      bevelEnabled: true,
      bevelSegments: 3,
      steps: 1,
      bevelSize: bevelSize,
      bevelThickness: bevelSize
    });
    geo.translate(0, 0, -depth * 0.5);
    return new THREE.Mesh(geo, mat);
  }

  // ==========================================================================
  // 1. ABYSSAL SEABED SET (`createAbyssalSeabedSet`)
  // ==========================================================================
  function createAbyssalSeabedSet(options) {
    options = options || {};
    var THREE = global.THREE;
    var seed = (options.seed !== undefined ? options.seed : 4011) | 0;
    var rng = getRNG(seed);
    var preset = options.preset || (options.stage && options.stage.presetName) || 'fern-noir';

    var width = options.width || 120;
    var depth = options.depth || 96;
    var segX = options.segX || 112;
    var segZ = options.segZ || 88;

    var root = new THREE.Group();
    root.name = 'AbyssalSeabedSet';

    // Deterministic trench heightfield function
    function sampleTerrainHeight(x, z) {
      // Central cable corridor is flat-bottomed trench around z = 0 (-6..+6), rising into flanking abyssal ridges
      var absZ = Math.abs(z);
      var canyonWall = Math.pow(Math.max(0, (absZ - 5.5) / 24), 1.65) * 7.8;
      var ridge1 = noise2D(x * 0.065, z * 0.065, seed + 17) * 2.35;
      var ridge2 = noise2D(x * 0.16 + 11.2, z * 0.16 - 4.7, seed + 53) * 0.78;
      var ripples = Math.sin(x * 0.55 + noise2D(x * 0.1, z * 0.1, seed + 89) * 2.2) * 0.11;
      var trenchSuppress = Math.min(1, Math.max(0.18, (absZ - 2.2) / 9.0));
      return canyonWall + (ridge1 + ridge2) * trenchSuppress + ripples - 0.55;
    }

    // 1. Multi-layered ocean trench terrain mesh with vertex-colored elevation shading
    var planeGeo = new THREE.PlaneGeometry(width, depth, segX, segZ);
    planeGeo.rotateX(-Math.PI * 0.5);

    var posAttr = planeGeo.attributes.position;
    var colors = new Float32Array(posAttr.count * 3);
    var colDeep = new THREE.Color(preset === 'vox-editorial' ? 0x161614 : 0x07111e);
    var colMid = new THREE.Color(preset === 'vox-editorial' ? 0x262522 : 0x102238);
    var colCrest = new THREE.Color(preset === 'kurz-cel' ? 0x312e81 : (preset === 'vox-editorial' ? 0x3a3834 : 0x1d3b5c));
    var tmpCol = new THREE.Color();

    for (var i = 0; i < posAttr.count; i++) {
      var vx = posAttr.getX(i);
      var vz = posAttr.getZ(i);
      var vy = sampleTerrainHeight(vx, vz);
      posAttr.setY(i, vy);

      var hNorm = Math.max(0, Math.min(1, (vy + 1.2) / 9.5));
      if (hNorm < 0.45) {
        tmpCol.copy(colDeep).lerp(colMid, hNorm / 0.45);
      } else {
        tmpCol.copy(colMid).lerp(colCrest, (hNorm - 0.45) / 0.55);
      }
      colors[i * 3] = tmpCol.r;
      colors[i * 3 + 1] = tmpCol.g;
      colors[i * 3 + 2] = tmpCol.b;
    }
    planeGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    planeGeo.computeVertexNormals();

    var terrainMat = makeMat({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.08,
      flatShading: true
    }, preset);
    var terrain = new THREE.Mesh(planeGeo, terrainMat);
    terrain.receiveShadow = true;
    terrain.castShadow = false;
    root.add(terrain);

    // 2. Bathymetric survey contour grid lines hugging terrain
    var contourVerts = [];
    var zStep = 4.0;
    for (var gz = -36; gz <= 36; gz += zStep) {
      for (var gx = -52; gx < 52; gx += 2.0) {
        var y0 = sampleTerrainHeight(gx, gz) + 0.045;
        var y1 = sampleTerrainHeight(gx + 2.0, gz) + 0.045;
        contourVerts.push(gx, y0, gz, gx + 2.0, y1, gz);
      }
    }
    for (var cx = -48; cx <= 48; cx += 6.0) {
      for (var cz = -34; cz < 34; cz += 2.0) {
        var cy0 = sampleTerrainHeight(cx, cz) + 0.045;
        var cy1 = sampleTerrainHeight(cx, cz + 2.0) + 0.045;
        contourVerts.push(cx, cy0, cz, cx, cy1, cz + 2.0);
      }
    }
    var contourGeo = new THREE.BufferGeometry();
    contourGeo.setAttribute('position', new THREE.Float32BufferAttribute(contourVerts, 3));
    var contourMat = new THREE.LineBasicMaterial({
      color: preset === 'vox-editorial' ? 0x78716c : (preset === 'kurz-cel' ? 0x818cf8 : 0x22d3ee),
      transparent: true,
      opacity: 0.14
    });
    var contourLines = new THREE.LineSegments(contourGeo, contourMat);
    root.add(contourLines);

    // 3. Atmospheric Abyssal Basalt Depth Pillars / Hydrothermal Spires
    var depthPillars = new THREE.Group();
    var pillarMat = makeMat({
      color: preset === 'vox-editorial' ? 0x22211f : 0x0b192c,
      roughness: 0.92,
      metalness: 0.12,
      flatShading: true
    }, preset);

    for (var p = 0; p < 18; p++) {
      var side = (p % 2 === 0) ? 1 : -1;
      var px = -46 + (p / 17) * 92 + (rng() - 0.5) * 4.5;
      var pz = side * (12.5 + rng() * 22);
      var pyBase = sampleTerrainHeight(px, pz) - 0.6;
      var pHeight = 6.5 + rng() * 14.5;
      var pRadBottom = 1.4 + rng() * 2.4;
      var pRadTop = pRadBottom * (0.25 + rng() * 0.35);

      var spireCluster = new THREE.Group();
      spireCluster.position.set(px, pyBase, pz);

      var mainSpireGeo = new THREE.CylinderGeometry(pRadTop, pRadBottom, pHeight, 7, 3);
      // Displace vertices slightly for organic fractured basalt columns
      var sPos = mainSpireGeo.attributes.position;
      for (var sv = 0; sv < sPos.count; sv++) {
        var sx = sPos.getX(sv);
        var sy = sPos.getY(sv);
        var sz = sPos.getZ(sv);
        var jitter = 0.85 + 0.28 * noise2D(sx * 0.9 + p, sy * 0.4, seed + 211);
        sPos.setX(sv, sx * jitter);
        sPos.setZ(sv, sz * jitter);
      }
      mainSpireGeo.computeVertexNormals();

      var mainSpire = new THREE.Mesh(mainSpireGeo, pillarMat);
      mainSpire.position.y = pHeight * 0.5;
      mainSpire.castShadow = true;
      mainSpire.receiveShadow = true;
      spireCluster.add(mainSpire);

      // Flanking secondary basalt column
      var subH = pHeight * (0.45 + rng() * 0.25);
      var subGeo = new THREE.CylinderGeometry(pRadTop * 0.7, pRadBottom * 0.65, subH, 6, 1);
      var subSpire = new THREE.Mesh(subGeo, pillarMat);
      subSpire.position.set((rng() - 0.5) * pRadBottom, subH * 0.45, (rng() - 0.5) * pRadBottom);
      subSpire.castShadow = true;
      spireCluster.add(subSpire);

      depthPillars.add(spireCluster);
    }
    root.add(depthPillars);

    // 4. Deterministic Seekable Drifting Marine Snow & Bioluminescent 3D Dust Particles
    var spriteTex = getBokehSpriteTexture();

    function buildSeekableParticles(count, boxW, boxH, boxD, colorHex, size, opacity, pSeed) {
      var pRng = getRNG(pSeed);
      var basePositions = new Float32Array(count * 3);
      var livePositions = new Float32Array(count * 3);
      var phases = new Float32Array(count * 3);

      for (var idx = 0; idx < count; idx++) {
        var bx = (pRng() - 0.5) * boxW;
        var by = 0.2 + pRng() * boxH;
        var bz = (pRng() - 0.5) * boxD;
        basePositions[idx * 3] = bx;
        basePositions[idx * 3 + 1] = by;
        basePositions[idx * 3 + 2] = bz;
        livePositions[idx * 3] = bx;
        livePositions[idx * 3 + 1] = by;
        livePositions[idx * 3 + 2] = bz;

        phases[idx * 3] = pRng() * Math.PI * 2;
        phases[idx * 3 + 1] = 0.22 + pRng() * 0.45; // freq
        phases[idx * 3 + 2] = 0.18 + pRng() * 0.48; // drift amp
      }

      var geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(livePositions, 3));

      var mat = new THREE.PointsMaterial({
        color: colorHex,
        size: size,
        map: spriteTex,
        transparent: true,
        opacity: opacity,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        sizeAttenuation: true
      });

      var pts = new THREE.Points(geo, mat);
      pts.userData.__noShadow = true;
      pts.userData.updateAtTime = function (t) {
        var arr = geo.attributes.position.array;
        for (var j = 0; j < count; j++) {
          var ph = phases[j * 3];
          var freq = phases[j * 3 + 1];
          var amp = phases[j * 3 + 2];
          var ox = basePositions[j * 3];
          var oy = basePositions[j * 3 + 1];
          var oz = basePositions[j * 3 + 2];

          // Pure deterministic function of t (100% seekable forward/backward!)
          arr[j * 3] = ox + Math.sin(t * freq + ph) * amp * 1.4 + (t * 0.12) % 6.0 - 3.0;
          arr[j * 3 + 1] = oy + Math.cos(t * (freq * 0.8) + ph * 1.3) * amp * 0.65;
          arr[j * 3 + 2] = oz + Math.sin(t * (freq * 0.7) - ph) * amp;
        }
        geo.attributes.position.needsUpdate = true;
      };
      return pts;
    }

    var sedimentParticles = buildSeekableParticles(680, 68, 16, 44, 0x94a3b8, 0.20, 0.42, seed + 501);
    var biolumParticles = buildSeekableParticles(150, 56, 13, 34, 0x22d3ee, 0.32, 0.65, seed + 709);
    root.add(sedimentParticles);
    root.add(biolumParticles);

    return {
      group: root,
      root: root,
      getHeightAt: sampleTerrainHeight,
      parts: {
        root: root,
        terrain: terrain,
        contourLines: contourLines,
        depthPillars: depthPillars,
        sedimentParticles: sedimentParticles,
        biolumParticles: biolumParticles
      },
      update: function (t) {
        sedimentParticles.userData.updateAtTime(t);
        biolumParticles.userData.updateAtTime(t);
      }
    };
  }

  // ==========================================================================
  // 2. SUBSEA FIBER CABLE RIG (`createSubseaFiberCableRig`)
  // ==========================================================================
  function createSubseaFiberCableRig(options) {
    options = options || {};
    var THREE = global.THREE;
    var preset = options.preset || (options.stage && options.stage.presetName) || 'fern-noir';

    var totalLen = options.length || 42;
    var baseR = options.radius || 0.36;
    var yElev = options.elevation !== undefined ? options.elevation : (baseR - 0.18);

    var root = new THREE.Group();
    root.name = 'SubseaFiberCableRig';
    root.position.y = yElev;

    // Materials
    var polySheathMat = makeMat({
      color: 0x162032,
      roughness: 0.62,
      metalness: 0.25
    }, preset);

    var hazardBandMat = makeMat({
      color: 0xf59e0b,
      roughness: 0.42,
      metalness: 0.18,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.15
    }, preset);

    var steelArmorMat = makeMat({
      color: 0x94a3b8,
      roughness: 0.32,
      metalness: 0.85
    }, preset);

    var copperMat = makeMat({
      color: 0xd97706,
      roughness: 0.24,
      metalness: 0.90,
      emissive: 0x7c2d12,
      emissiveIntensity: 0.12
    }, preset);

    var glassBufferMat = makeMat({
      color: 0x0ea5e9,
      roughness: 0.15,
      metalness: 0.1,
      transparent: true,
      opacity: 0.34,
      forceStandard: true
    }, preset);

    var opticalFiberMat = new THREE.MeshStandardMaterial({
      color: 0xe0f2fe,
      emissive: 0x38bdf8,
      emissiveIntensity: 1.85,
      roughness: 0.15,
      metalness: 0.05
    });

    var pulsePacketMat = new THREE.MeshBasicMaterial({
      color: 0xfef08a
    });

    // Stepped Engineering Cutaway Layout along X-axis:
    // [-totalLen/2 .. -0.8] Intact outer armored sheath (with repeater inline at repeaterX = -6.5)
    // [-0.8 .. +1.2] Helical galvanized steel armor wires exposed
    // [+1.2 .. +3.2] Gleaming 10kV copper power conductor tube exposed
    // [+3.2 .. +6.4] Translucent buffer + glowing pulsing optical glass fiber core exposed!
    // [+6.4 .. +totalLen/2] Intact outer armored sheath continues across seabed!
    var armorGroup = new THREE.Group();
    var copperGroup = new THREE.Group();
    var coreGroup = new THREE.Group();

    var leftStart = -totalLen * 0.5;
    var cutStart = options.cutaway !== false ? -0.8 : 9999;
    var steelEnd = 1.2;
    var copperEnd = 3.2;
    var coreEnd = 6.4;
    var rightEnd = totalLen * 0.5;

    function makeHorizCyl(rTop, rBot, x0, x1, radialSegs, mat) {
      var len = Math.max(0.01, x1 - x0);
      var geo = new THREE.CylinderGeometry(rTop, rBot, len, radialSegs || 28, 1);
      geo.rotateZ(Math.PI * 0.5);
      var mesh = new THREE.Mesh(geo, mat);
      mesh.position.x = (x0 + x1) * 0.5;
      return mesh;
    }

    if (options.cutaway !== false) {
      // Left intact outer polyethylene jacket
      armorGroup.add(makeHorizCyl(baseR, baseR, leftStart, cutStart, 28, polySheathMat));
      // Right intact outer polyethylene jacket
      armorGroup.add(makeHorizCyl(baseR, baseR, coreEnd, rightEnd, 28, polySheathMat));

      // Machined cutaway bevel collars
      armorGroup.add(makeHorizCyl(baseR * 1.05, baseR * 0.92, cutStart - 0.14, cutStart + 0.04, 28, steelArmorMat));
      armorGroup.add(makeHorizCyl(baseR * 0.92, baseR * 1.05, coreEnd - 0.04, coreEnd + 0.14, 28, steelArmorMat));

      // Hazard warning stripes along outer sheath
      var stripeOffsets = [-12, -2.2, 8.0, 14.5];
      for (var si = 0; si < stripeOffsets.length; si++) {
        armorGroup.add(makeHorizCyl(baseR * 1.015, baseR * 1.015, stripeOffsets[si], stripeOffsets[si] + 0.28, 28, hazardBandMat));
      }

      // Exposed helical galvanized steel armor wire strands (12 coiled tubes)
      var wireCount = 12;
      var wireOrbitR = baseR * 0.84;
      var wireRad = baseR * 0.088;
      for (var w = 0; w < wireCount; w++) {
        var baseAngle = (w / wireCount) * Math.PI * 2;
        var curvePts = [];
        var steps = 22;
        for (var st = 0; st <= steps; st++) {
          var u = st / steps;
          var wx = cutStart - 0.05 + u * (steelEnd - cutStart + 0.1);
          var ang = baseAngle + u * Math.PI * 1.45;
          curvePts.push(new THREE.Vector3(wx, Math.cos(ang) * wireOrbitR, Math.sin(ang) * wireOrbitR));
        }
        var helixCurve = new THREE.CatmullRomCurve3(curvePts);
        var wireGeo = new THREE.TubeGeometry(helixCurve, 22, wireRad, 8, false);
        armorGroup.add(new THREE.Mesh(wireGeo, steelArmorMat));
      }
      // Inner bedding under armor wires
      armorGroup.add(makeHorizCyl(baseR * 0.74, baseR * 0.74, cutStart - 0.1, steelEnd + 0.05, 24, polySheathMat));

      // Stepped 10,000V Copper Power Conductor Sleeve
      copperGroup.add(makeHorizCyl(baseR * 0.62, baseR * 0.62, cutStart - 0.1, copperEnd, 28, copperMat));
      // Copper cutaway lip ring
      copperGroup.add(makeHorizCyl(baseR * 0.65, baseR * 0.56, copperEnd - 0.08, copperEnd + 0.03, 28, copperMat));

      // Translucent inner polycarbonate buffer tube
      var bufferMesh = makeHorizCyl(baseR * 0.44, baseR * 0.44, copperEnd - 0.1, coreEnd + 0.1, 24, glassBufferMat);
      bufferMesh.userData.__noShadow = true;
      coreGroup.add(bufferMesh);
    } else {
      armorGroup.add(makeHorizCyl(baseR, baseR, leftStart, rightEnd, 28, polySheathMat));
    }

    // Bundle of 7 Optical Glass Fibers running through the cutaway core
    var fiberSpanStart = options.cutaway !== false ? (copperEnd - 0.2) : leftStart;
    var fiberSpanEnd = options.cutaway !== false ? (coreEnd + 0.2) : rightEnd;
    var fiberOffsets = [[0, 0]];
    for (var fi = 0; fi < 6; fi++) {
      var fa = (fi / 6) * Math.PI * 2;
      fiberOffsets.push([Math.cos(fa) * baseR * 0.21, Math.sin(fa) * baseR * 0.21]);
    }

    for (var f = 0; f < fiberOffsets.length; f++) {
      var fMesh = makeHorizCyl(baseR * 0.058, baseR * 0.058, fiberSpanStart, fiberSpanEnd, 12, opticalFiberMat);
      fMesh.position.y = fiberOffsets[f][0];
      fMesh.position.z = fiberOffsets[f][1];
      fMesh.userData.__noShadow = true;
      coreGroup.add(fMesh);
    }

    // Animated Laser Data Pulse Packets racing along the optical fibers
    var pulsePackets = new THREE.Group();
    var packetList = [];
    for (var pk = 0; pk < 10; pk++) {
      var pGeo = new THREE.CylinderGeometry(baseR * 0.082, baseR * 0.082, 0.34, 10);
      pGeo.rotateZ(Math.PI * 0.5);
      var pMesh = new THREE.Mesh(pGeo, pulsePacketMat);
      var lane = fiberOffsets[pk % fiberOffsets.length];
      pMesh.position.set(fiberSpanStart, lane[0], lane[1]);
      pMesh.userData.__noShadow = true;
      pulsePackets.add(pMesh);
      packetList.push({
        mesh: pMesh,
        phase: pk / 10,
        speed: 1.1 + (pk % 3) * 0.35
      });
    }
    coreGroup.add(pulsePackets);

    root.add(armorGroup);
    root.add(copperGroup);
    root.add(coreGroup);

    // 2. Subsea Optical Repeater Housing Unit (Torpedo Pressure Vessel + Cooling Fins + Beacons)
    var repeater = new THREE.Group();
    var repX = options.repeaterX !== undefined ? options.repeaterX : -6.2;
    repeater.position.x = repX;

    var titaniumMat = makeMat({
      color: 0x334155,
      roughness: 0.36,
      metalness: 0.78
    }, preset);
    var darkFlangeMat = makeMat({
      color: 0x0f172a,
      roughness: 0.5,
      metalness: 0.65
    }, preset);

    // Main pressure hull
    repeater.add(makeHorizCyl(baseR * 2.35, baseR * 2.35, -1.5, 1.5, 32, titaniumMat));
    // Tapered bulkhead cones
    repeater.add(makeHorizCyl(baseR * 2.35, baseR * 1.35, -2.15, -1.5, 28, darkFlangeMat));
    repeater.add(makeHorizCyl(baseR * 1.35, baseR * 2.35, 1.5, 2.15, 28, darkFlangeMat));
    // Ribbed bend-restrictor boots
    for (var br = 0; br < 5; br++) {
      var bxL = -2.32 - br * 0.24;
      var bxR = 2.32 + br * 0.24;
      var bScale = 1 - br * 0.11;
      repeater.add(makeHorizCyl(baseR * 1.35 * bScale, baseR * 1.35 * bScale, bxL - 0.08, bxL + 0.08, 20, hazardBandMat));
      repeater.add(makeHorizCyl(baseR * 1.35 * bScale, baseR * 1.35 * bScale, bxR - 0.08, bxR + 0.08, 20, hazardBandMat));
    }
    // Titanium heat-dissipation fins
    for (var hf = -4; hf <= 4; hf++) {
      var finX = hf * 0.28;
      repeater.add(makeHorizCyl(baseR * 2.58, baseR * 2.58, finX - 0.04, finX + 0.04, 32, darkFlangeMat));
    }

    // Status telemetry beacons on repeater top
    var beaconMat = new THREE.MeshStandardMaterial({
      color: 0x22d3ee,
      emissive: 0x22d3ee,
      emissiveIntensity: 2.2,
      roughness: 0.2
    });
    var beacons = new THREE.Group();
    var bGeo = new THREE.SphereGeometry(baseR * 0.22, 12, 12);
    var beacon1 = new THREE.Mesh(bGeo, beaconMat);
    beacon1.position.set(-1.1, baseR * 2.42, 0);
    var beacon2 = new THREE.Mesh(bGeo, beaconMat);
    beacon2.position.set(1.1, baseR * 2.42, 0);
    beacons.add(beacon1, beacon2);
    repeater.add(beacons);
    root.add(repeater);

    // 3. Electromagnetic Field Aura Rings (`emfRings`) around high-voltage conductor
    var emfRings = new THREE.Group();
    emfRings.position.x = options.emfX !== undefined ? options.emfX : 2.2;
    var emfRingList = [];
    for (var er = 0; er < 5; er++) {
      var torusGeo = new THREE.TorusGeometry(baseR * (1.45 + er * 0.55), 0.018, 12, 48);
      torusGeo.rotateY(Math.PI * 0.5);
      var torusMat = new THREE.MeshBasicMaterial({
        color: er % 2 === 0 ? 0x22d3ee : 0xf59e0b,
        transparent: true,
        opacity: 0.42 - er * 0.06,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      });
      var ringMesh = new THREE.Mesh(torusGeo, torusMat);
      ringMesh.position.x = (er - 2) * 0.55;
      ringMesh.userData.__noShadow = true;
      emfRings.add(ringMesh);
      emfRingList.push({ mesh: ringMesh, mat: torusMat, index: er });
    }
    if (options.showEmf === false) {
      emfRings.visible = false;
    }
    root.add(emfRings);

    // 4. Electrical Bite / Fault Spark Assembly (`damageSpark`)
    var damageSpark = new THREE.Group();
    damageSpark.position.set(options.sparkX !== undefined ? options.sparkX : 1.1, baseR * 0.75, 0);
    damageSpark.visible = Boolean(options.showSpark);

    var sparkMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
    var sparkArcs = [];
    for (var sa = 0; sa < 8; sa++) {
      var arcGeo = new THREE.ConeGeometry(0.045, 0.75, 5);
      arcGeo.translate(0, 0.375, 0);
      var arcMesh = new THREE.Mesh(arcGeo, sparkMat);
      arcMesh.rotation.set((sa * 1.1) % 3.1, (sa * 1.9) % 6.2, (sa * 0.8) - 1.2);
      arcMesh.userData.__noShadow = true;
      damageSpark.add(arcMesh);
      sparkArcs.push(arcMesh);
    }
    var sparkLight = new THREE.PointLight(0xf59e0b, 3.2, 7.5);
    damageSpark.add(sparkLight);
    root.add(damageSpark);

    enableShadows(root, true, true);

    return {
      group: root,
      root: root,
      parts: {
        root: root,
        core: coreGroup,
        copperConductor: copperGroup,
        armor: armorGroup,
        repeater: repeater,
        beacons: beacons,
        emfRings: emfRings,
        damageSpark: damageSpark,
        pulsePackets: pulsePackets
      },
      update: function (t) {
        // 1. Travel optical laser data packets deterministically along fiber core
        var span = Math.max(0.2, fiberSpanEnd - fiberSpanStart);
        for (var i = 0; i < packetList.length; i++) {
          var pkObj = packetList[i];
          var u = ((t * pkObj.speed + pkObj.phase) % 1 + 1) % 1;
          pkObj.mesh.position.x = fiberSpanStart + u * span;
        }
        opticalFiberMat.emissiveIntensity = 1.65 + 0.45 * Math.sin(t * 6.0);
        beaconMat.emissiveIntensity = 1.2 + 1.4 * Math.max(0, Math.sin(t * 3.6));

        // 2. Pulse electromagnetic aura rings
        if (emfRings.visible) {
          for (var r = 0; r < emfRingList.length; r++) {
            var item = emfRingList[r];
            var wave = ((t * 0.85 + item.index * 0.2) % 1 + 1) % 1;
            var sc = 0.75 + wave * 1.15;
            item.mesh.scale.set(1, sc, sc);
            item.mat.opacity = Math.sin(wave * Math.PI) * 0.48;
          }
        }

        // 3. Deterministic spark crackle if damageSpark is active
        if (damageSpark.visible) {
          var flicker = 0.6 + 0.6 * Math.abs(Math.sin(t * 28.0) * Math.cos(t * 17.3));
          sparkLight.intensity = 3.5 * flicker;
          for (var s = 0; s < sparkArcs.length; s++) {
            var sScale = 0.45 + 0.85 * Math.abs(Math.sin(t * 24.0 + s * 2.1));
            sparkArcs[s].scale.set(1, sScale, 1);
          }
        }
      }
    };
  }

  // ==========================================================================
  // 3. DEEP-SEA SHARK RIG (`createDeepSeaSharkRig`)
  // ==========================================================================
  function createDeepSeaSharkRig(options) {
    options = options || {};
    var THREE = global.THREE;
    var preset = options.preset || (options.stage && options.stage.presetName) || 'fern-noir';

    // Nose points along +X, dorsal fin +Y, pectoral fins ±Z (~4.4m total length)
    var root = new THREE.Group();
    root.name = 'DeepSeaSharkRig';

    var dorsalSkinMat = makeMat({
      color: preset === 'kurz-cel' ? 0x3b82f6 : 0x1e2d42,
      roughness: 0.48,
      metalness: 0.18,
      flatShading: true
    }, preset);

    var ventralSkinMat = makeMat({
      color: preset === 'kurz-cel' ? 0x93c5fd : 0x64748b,
      roughness: 0.56,
      metalness: 0.10,
      flatShading: true
    }, preset);

    var gillDarkMat = makeMat({
      color: 0x09101d,
      roughness: 0.8,
      metalness: 0.1
    }, preset);

    var toothMat = makeMat({
      color: 0xf8fafc,
      roughness: 0.25,
      metalness: 0.05
    }, preset);

    var eyeMat = new THREE.MeshStandardMaterial({
      color: 0x020617,
      roughness: 0.08,
      metalness: 0.4
    });

    var ampullaeMat = new THREE.MeshStandardMaterial({
      color: 0x67e8f9,
      emissive: 0x22d3ee,
      emissiveIntensity: 2.1,
      roughness: 0.2
    });

    // Sculpted fusiform body lofted along X using elliptical cross-sections
    var body = new THREE.Group();
    root.add(body);

    function createLoftedSegment(stations, radialSegs, mat) {
      // stations: array of [x, radiusY, radiusZ, offsetY]
      var segCount = stations.length - 1;
      var rSegs = radialSegs || 14;
      var positions = [];
      var indices = [];

      for (var i = 0; i < stations.length; i++) {
        var st = stations[i];
        var sx = st[0];
        var ry = st[1];
        var rz = st[2];
        var oy = st[3] || 0;
        for (var j = 0; j <= rSegs; j++) {
          var theta = (j / rSegs) * Math.PI * 2;
          // Slightly flattened belly and keeled dorsal ridge for authentic shark silhouette
          var cosT = Math.cos(theta);
          var sinT = Math.sin(theta);
          var yShape = cosT >= 0 ? Math.pow(cosT, 0.88) * ry : -Math.pow(-cosT, 1.12) * ry * 0.82;
          var zShape = sinT * rz;
          positions.push(sx, yShape + oy, zShape);
        }
      }

      var ringStride = rSegs + 1;
      for (var s = 0; s < segCount; s++) {
        for (var r = 0; r < rSegs; r++) {
          var a = s * ringStride + r;
          var b = (s + 1) * ringStride + r;
          var c = (s + 1) * ringStride + (r + 1);
          var d = s * ringStride + (r + 1);
          indices.push(a, b, d);
          indices.push(b, c, d);
        }
      }

      var geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      return new THREE.Mesh(geo, mat);
    }

    // Main mid-torso fuselage (-0.95 to +0.95)
    var torsoMesh = createLoftedSegment([
      [-0.95, 0.30, 0.26, 0.00],
      [-0.50, 0.42, 0.38, 0.02],
      [ 0.00, 0.48, 0.44, 0.04],
      [ 0.50, 0.45, 0.42, 0.03],
      [ 0.95, 0.38, 0.37, 0.01]
    ], 14, dorsalSkinMat);
    body.add(torsoMesh);

    // Pale counter-shaded ventral belly plate
    var bellyMesh = createLoftedSegment([
      [-0.88, 0.16, 0.21, -0.14],
      [-0.35, 0.24, 0.33, -0.18],
      [ 0.25, 0.25, 0.36, -0.18],
      [ 0.88, 0.20, 0.30, -0.14]
    ], 12, ventralSkinMat);
    body.add(bellyMesh);

    // 5 Carved Gill Slits on Left & Right Flanks
    for (var g = 0; g < 5; g++) {
      var gx = 0.56 + g * 0.078;
      var gillGeo = new THREE.BoxGeometry(0.025, 0.23 - g * 0.012, 0.77 - g * 0.018);
      var gillMesh = new THREE.Mesh(gillGeo, gillDarkMat);
      gillMesh.position.set(gx, -0.02, 0);
      body.add(gillMesh);
    }

    // Primary Swept Dorsal Fin (Extruded hydrofoil)
    var dorsalFin = createExtrudedFin([
      [-0.38, 0.40],
      [ 0.32, 0.42],
      [ 0.05, 0.85, -0.22, 1.18],
      [-0.36, 1.12],
      [-0.24, 0.72, -0.38, 0.40]
    ], 0.055, 0.016, dorsalSkinMat);
    body.add(dorsalFin);

    // Articulated Left & Right Pectoral Fins
    var pectoralL = new THREE.Group();
    pectoralL.position.set(0.38, -0.22, 0.34);
    var pecFinGeoL = createExtrudedFin([
      [-0.22, 0],
      [ 0.26, 0],
      [-0.10, -0.88],
      [-0.36, -0.82]
    ], 0.04, 0.014, dorsalSkinMat);
    pecFinGeoL.rotation.x = 1.18;
    pecFinGeoL.rotation.z = -0.18;
    pectoralL.add(pecFinGeoL);
    body.add(pectoralL);

    var pectoralR = new THREE.Group();
    pectoralR.position.set(0.38, -0.22, -0.34);
    var pecFinGeoR = createExtrudedFin([
      [-0.22, 0],
      [ 0.26, 0],
      [-0.10, -0.88],
      [-0.36, -0.82]
    ], 0.04, 0.014, dorsalSkinMat);
    pecFinGeoR.rotation.x = -1.18;
    pecFinGeoR.rotation.z = -0.18;
    pectoralR.add(pecFinGeoR);
    body.add(pectoralR);

    // Articulated Head, Snout, Upper/Lower Jaws & Glowing Ampullae of Lorenzini
    var head = new THREE.Group();
    head.position.set(0.92, 0.01, 0);
    body.add(head);

    var jawUpper = new THREE.Group();
    head.add(jawUpper);

    var snoutMesh = createLoftedSegment([
      [0.00, 0.37, 0.36,  0.00],
      [0.38, 0.29, 0.31,  0.02],
      [0.78, 0.17, 0.22,  0.03],
      [1.08, 0.06, 0.10,  0.03],
      [1.16, 0.02, 0.03,  0.03]
    ], 14, dorsalSkinMat);
    jawUpper.add(snoutMesh);

    // Predatory Deep-Sea Eyes
    var eyeGeo = new THREE.SphereGeometry(0.048, 12, 12);
    var eyeL = new THREE.Mesh(eyeGeo, eyeMat);
    eyeL.position.set(0.54, 0.09, 0.25);
    var eyeR = new THREE.Mesh(eyeGeo, eyeMat);
    eyeR.position.set(0.54, 0.09, -0.25);
    jawUpper.add(eyeL, eyeR);

    // Upper serrated teeth row
    for (var ut = 0; ut < 7; ut++) {
      var tAng = ((ut / 6) - 0.5) * 1.9;
      var tx = 0.44 + Math.cos(tAng) * 0.22;
      var tz = Math.sin(tAng) * 0.18;
      var toothU = new THREE.Mesh(new THREE.ConeGeometry(0.018, 0.065, 4), toothMat);
      toothU.rotation.x = Math.PI;
      toothU.position.set(tx, -0.09, tz);
      jawUpper.add(toothU);
    }

    // Glowing Ampullae of Lorenzini Electro-Receptor Pores on Snout
    var ampullaeGlow = new THREE.Group();
    var poreGeo = new THREE.SphereGeometry(0.016, 8, 8);
    var poreCoords = [
      [1.06, -0.01,  0.05], [1.06, -0.01, -0.05],
      [0.96, -0.03,  0.10], [0.96, -0.03, -0.10], [0.98,  0.03,  0.08], [0.98,  0.03, -0.08],
      [0.84, -0.06,  0.14], [0.84, -0.06, -0.14], [0.86,  0.02,  0.16], [0.86,  0.02, -0.16],
      [0.72, -0.08,  0.18], [0.72, -0.08, -0.18], [0.74,  0.00,  0.21], [0.74,  0.00, -0.21],
      [0.60, -0.09,  0.20], [0.60, -0.09, -0.20], [0.90, -0.05,  0.04], [0.90, -0.05, -0.04]
    ];
    for (var ap = 0; ap < poreCoords.length; ap++) {
      var pore = new THREE.Mesh(poreGeo, ampullaeMat);
      pore.position.set(poreCoords[ap][0], poreCoords[ap][1], poreCoords[ap][2]);
      pore.userData.__noShadow = true;
      ampullaeGlow.add(pore);
    }
    // Subtle translucent electro-sensory wave ring around rostrum tip
    var senseRingGeo = new THREE.RingGeometry(0.16, 0.19, 32);
    senseRingGeo.rotateY(Math.PI * 0.5);
    var senseRingMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.35,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    var senseRing = new THREE.Mesh(senseRingGeo, senseRingMat);
    senseRing.position.set(1.05, 0.01, 0);
    senseRing.userData.__noShadow = true;
    ampullaeGlow.add(senseRing);
    jawUpper.add(ampullaeGlow);

    // Hinged Lower Jaw (`jawLower`)
    var jawLower = new THREE.Group();
    jawLower.position.set(0.15, -0.14, 0);
    head.add(jawLower);

    var mandibleMesh = createLoftedSegment([
      [0.00, 0.14, 0.25, 0.00],
      [0.28, 0.11, 0.21, 0.01],
      [0.54, 0.06, 0.13, 0.03],
      [0.66, 0.03, 0.06, 0.04]
    ], 12, ventralSkinMat);
    jawLower.add(mandibleMesh);

    for (var lt = 0; lt < 7; lt++) {
      var lAng = ((lt / 6) - 0.5) * 1.8;
      var ltx = 0.26 + Math.cos(lAng) * 0.20;
      var ltz = Math.sin(lAng) * 0.15;
      var toothL = new THREE.Mesh(new THREE.ConeGeometry(0.016, 0.058, 4), toothMat);
      toothL.position.set(ltx, 0.07, ltz);
      jawLower.add(toothL);
    }
    jawLower.rotation.z = -0.12; // Slight predatory resting gape

    // Articulated Posterior Tail Peduncle (`tailMid`) & Caudal Tail Fin (`tailFin`)
    var tailMid = new THREE.Group();
    tailMid.position.set(-0.92, 0.0, 0);
    body.add(tailMid);

    var peduncleMesh = createLoftedSegment([
      [-1.08, 0.11, 0.08, 0.00],
      [-0.70, 0.18, 0.14, 0.00],
      [-0.32, 0.25, 0.21, 0.00],
      [ 0.04, 0.30, 0.26, 0.00]
    ], 12, dorsalSkinMat);
    tailMid.add(peduncleMesh);

    // Secondary small pelvic/adipose dorsal finlet on peduncle
    var secondDorsal = createExtrudedFin([
      [-0.62, 0.16],
      [-0.38, 0.20],
      [-0.56, 0.38],
      [-0.70, 0.34]
    ], 0.03, 0.008, dorsalSkinMat);
    tailMid.add(secondDorsal);

    var tailFin = new THREE.Group();
    tailFin.position.set(-1.05, 0, 0);
    tailMid.add(tailFin);

    var caudalFinMesh = createExtrudedFin([
      [ 0.05,  0.10],
      [-0.68,  0.96],
      [-0.82,  0.88],
      [-0.32,  0.04],
      [-0.56, -0.62],
      [-0.42, -0.66],
      [ 0.05, -0.09]
    ], 0.042, 0.012, dorsalSkinMat);
    tailFin.add(caudalFinMesh);

    enableShadows(root, true, true);

    var swimFreq = options.swimSpeed !== undefined ? options.swimSpeed : 2.6;
    var swimAmp = options.swimAmp !== undefined ? options.swimAmp : 1.0;

    return {
      group: root,
      root: root,
      setBite: function (openAmount) {
        var amt = Math.max(0, Math.min(1, openAmount || 0));
        jawLower.rotation.z = -0.08 - amt * 0.58;
        jawUpper.rotation.z = amt * 0.14;
      },
      parts: {
        root: root,
        body: body,
        head: head,
        jawUpper: jawUpper,
        jawLower: jawLower,
        dorsalFin: dorsalFin,
        tailMid: tailMid,
        tailFin: tailFin,
        pectoralL: pectoralL,
        pectoralR: pectoralR,
        ampullaeGlow: ampullaeGlow
      },
      update: function (t) {
        if (options.autoSwim !== false) {
          var w = t * swimFreq;
          body.rotation.y = Math.sin(w) * 0.065 * swimAmp;
          head.rotation.y = -Math.sin(w - 0.4) * 0.045 * swimAmp;
          tailMid.rotation.y = Math.sin(w - 1.15) * 0.22 * swimAmp;
          tailFin.rotation.y = Math.sin(w - 2.1) * 0.34 * swimAmp;
          pectoralL.rotation.z = Math.sin(w * 0.5) * 0.06 * swimAmp;
          pectoralR.rotation.z = -Math.sin(w * 0.5) * 0.06 * swimAmp;
        }

        // Pulse Ampullae of Lorenzini electro-receptors
        var pulse = 1.4 + 1.1 * (0.5 + 0.5 * Math.sin(t * 5.2));
        ampullaeMat.emissiveIntensity = pulse;
        var ringWave = ((t * 0.9) % 1 + 1) % 1;
        senseRing.scale.setScalar(0.8 + ringWave * 1.9);
        senseRingMat.opacity = Math.sin(ringWave * Math.PI) * 0.42;
      }
    };
  }

  // ==========================================================================
  // 4. DEEP-SEA INSPECTION ROV RIG (`createDeepRovRig`)
  // ==========================================================================
  function createDeepRovRig(options) {
    options = options || {};
    var THREE = global.THREE;
    var preset = options.preset || (options.stage && options.stage.presetName) || 'fern-noir';

    // Forward axis is +X
    var root = new THREE.Group();
    root.name = 'DeepRovRig';

    var foamYellowMat = makeMat({
      color: 0xf59e0b,
      roughness: 0.38,
      metalness: 0.16
    }, preset);

    var frameDarkMat = makeMat({
      color: 0x1e293b,
      roughness: 0.46,
      metalness: 0.72
    }, preset);

    var steelDetailMat = makeMat({
      color: 0x94a3b8,
      roughness: 0.28,
      metalness: 0.85
    }, preset);

    var glassDomeMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.06,
      metalness: 0.25,
      transparent: true,
      opacity: 0.78
    });

    var ledLensMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xe0f2fe,
      emissiveIntensity: 3.0,
      roughness: 0.1
    });

    // 1. Hull & Syntactic Buoyancy Module + Structural Cage
    var hull = new THREE.Group();
    root.add(hull);

    // Upper beveled syntactic buoyancy block (composed of main module + sculpted chamfered nose & side pods)
    var mainFoam = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.56, 1.32), foamYellowMat);
    mainFoam.position.set(0, 0.38, 0);
    hull.add(mainFoam);

    var sidePodGeo = new THREE.CylinderGeometry(0.24, 0.24, 1.92, 16);
    sidePodGeo.rotateZ(Math.PI * 0.5);
    var podL = new THREE.Mesh(sidePodGeo, foamYellowMat);
    podL.position.set(0, 0.42, 0.62);
    var podR = new THREE.Mesh(sidePodGeo, foamYellowMat);
    podR.position.set(0, 0.42, -0.62);
    hull.add(podL, podR);

    // Recessed dark panel seam bands across yellow hull
    var seamBand1 = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.60, 1.76), frameDarkMat);
    seamBand1.position.set(-0.35, 0.39, 0);
    var seamBand2 = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.60, 1.76), frameDarkMat);
    seamBand2.position.set(0.35, 0.39, 0);
    hull.add(seamBand1, seamBand2);

    // Lower titanium electronics chassis & twin pressure canisters
    var lowerDeck = new THREE.Mesh(new THREE.BoxGeometry(1.72, 0.44, 1.16), frameDarkMat);
    lowerDeck.position.set(-0.04, -0.08, 0);
    hull.add(lowerDeck);

    var canisterGeo = new THREE.CylinderGeometry(0.18, 0.18, 1.36, 18);
    canisterGeo.rotateZ(Math.PI * 0.5);
    var canL = new THREE.Mesh(canisterGeo, steelDetailMat);
    canL.position.set(-0.15, -0.06, 0.42);
    var canR = new THREE.Mesh(canisterGeo, steelDetailMat);
    canR.position.set(-0.15, -0.06, -0.42);
    hull.add(canL, canR);

    // Landing skids & tubular crash bumpers
    var skidGeo = new THREE.BoxGeometry(2.15, 0.08, 0.12);
    var skidL = new THREE.Mesh(skidGeo, frameDarkMat);
    skidL.position.set(0.04, -0.46, 0.64);
    var skidR = new THREE.Mesh(skidGeo, frameDarkMat);
    skidR.position.set(0.04, -0.46, -0.64);
    hull.add(skidL, skidR);

    var strutGeo = new THREE.CylinderGeometry(0.04, 0.04, 0.42, 10);
    var strutCoords = [[-0.72, 0.64], [0.72, 0.64], [-0.72, -0.64], [0.72, -0.64]];
    for (var st = 0; st < strutCoords.length; st++) {
      var strut = new THREE.Mesh(strutGeo, steelDetailMat);
      strut.position.set(strutCoords[st][0], -0.25, strutCoords[st][1]);
      hull.add(strut);
    }

    // Top tether umbilical bell + strobe beacon
    var tetherBell = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.16, 0.28, 14), steelDetailMat);
    tetherBell.position.set(-0.1, 0.80, 0);
    hull.add(tetherBell);

    var strobeMat = new THREE.MeshStandardMaterial({
      color: 0xfef08a,
      emissive: 0xf59e0b,
      emissiveIntensity: 2.0,
      roughness: 0.2
    });
    var topStrobe = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 0.14, 12), strobeMat);
    topStrobe.position.set(-0.68, 0.74, 0);
    hull.add(topStrobe);

    // 2. Ducted Vectored Thrusters (`thrusters`)
    var thrusters = new THREE.Group();
    root.add(thrusters);
    var propellerRotors = [];

    function buildDuctedThruster(pos, rot) {
      var unit = new THREE.Group();
      unit.position.set(pos[0], pos[1], pos[2]);
      if (rot) unit.rotation.set(rot[0], rot[1], rot[2]);

      var shroudGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.26, 18, 1, true);
      shroudGeo.rotateZ(Math.PI * 0.5);
      var shroudMat = makeMat({
        color: 0x0f172a,
        roughness: 0.4,
        metalness: 0.75,
        side: THREE.DoubleSide
      }, preset);
      unit.add(new THREE.Mesh(shroudGeo, shroudMat));

      var hub = new THREE.Group();
      var centerCone = new THREE.Mesh(new THREE.SphereGeometry(0.065, 10, 10), steelDetailMat);
      hub.add(centerCone);
      for (var b = 0; b < 3; b++) {
        var blade = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.17, 0.065), foamYellowMat);
        var ba = (b / 3) * Math.PI * 2;
        blade.position.set(0, Math.cos(ba) * 0.10, Math.sin(ba) * 0.10);
        blade.rotation.x = ba;
        blade.rotation.y = 0.45;
        hub.add(blade);
      }
      unit.add(hub);
      propellerRotors.push(hub);
      return unit;
    }

    thrusters.add(buildDuctedThruster([-1.06, 0.04,  0.48], [0,  0.18, 0]));
    thrusters.add(buildDuctedThruster([-1.06, 0.04, -0.48], [0, -0.18, 0]));
    thrusters.add(buildDuctedThruster([-0.22, 0.58,  0.84], [0, 0, Math.PI * 0.42]));
    thrusters.add(buildDuctedThruster([-0.22, 0.58, -0.84], [0, 0, Math.PI * 0.42]));

    // 3. Gimbaled Front Optical & Sonar Camera Pod (`cameraPod`)
    var cameraPod = new THREE.Group();
    cameraPod.position.set(0.96, 0.08, 0);
    root.add(cameraPod);

    var camHousing = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.21, 0.30, 18), frameDarkMat);
    camHousing.rotation.z = Math.PI * 0.5;
    cameraPod.add(camHousing);

    var dome = new THREE.Mesh(new THREE.SphereGeometry(0.18, 18, 18), glassDomeMat);
    dome.position.x = 0.14;
    cameraPod.add(dome);

    var laserMat = new THREE.MeshBasicMaterial({ color: 0x10b981 });
    var laserL = new THREE.Mesh(new THREE.SphereGeometry(0.022, 8, 8), laserMat);
    laserL.position.set(0.26, -0.08, 0.09);
    var laserR = new THREE.Mesh(new THREE.SphereGeometry(0.022, 8, 8), laserMat);
    laserR.position.set(0.26, -0.08, -0.09);
    cameraPod.add(laserL, laserR);

    // 4. Dual Hydraulic Manipulator Arms (`manipulatorArmL`, `manipulatorArmR`)
    function buildManipulatorArm(sideSign) {
      var armRoot = new THREE.Group();
      armRoot.position.set(0.84, -0.28, sideSign * 0.52);

      var shoulder = new THREE.Mesh(new THREE.SphereGeometry(0.10, 12, 12), steelDetailMat);
      armRoot.add(shoulder);

      var boom1 = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.09, 0.09), frameDarkMat);
      boom1.position.set(0.26, -0.08, -sideSign * 0.05);
      boom1.rotation.z = -0.26;
      armRoot.add(boom1);

      var elbow = new THREE.Group();
      elbow.position.set(0.52, -0.16, -sideSign * 0.10);
      armRoot.add(elbow);
      elbow.add(new THREE.Mesh(new THREE.SphereGeometry(0.08, 10, 10), foamYellowMat));

      var forearm = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.075, 0.075), steelDetailMat);
      forearm.position.set(0.22, 0.04, -sideSign * 0.06);
      forearm.rotation.z = 0.22;
      elbow.add(forearm);

      // Pincer Claw
      var wrist = new THREE.Group();
      wrist.position.set(0.45, 0.09, -sideSign * 0.10);
      elbow.add(wrist);

      var clawTop = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.03, 0.05), foamYellowMat);
      clawTop.position.set(0.08, 0.045, 0);
      clawTop.rotation.z = -0.22;
      var clawBot = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.03, 0.05), foamYellowMat);
      clawBot.position.set(0.08, -0.045, 0);
      clawBot.rotation.z = 0.22;
      wrist.add(clawTop, clawBot);

      armRoot.userData.elbow = elbow;
      armRoot.userData.wrist = wrist;
      return armRoot;
    }

    var manipulatorArmL = buildManipulatorArm(1);
    var manipulatorArmR = buildManipulatorArm(-1);
    root.add(manipulatorArmL, manipulatorArmR);

    // 5. Dual Spotlights + Translucent Volumetric Light Cones (`dualSpotlights`, `volumetricCones`)
    var dualSpotlights = new THREE.Group();
    var volumetricCones = new THREE.Group();
    root.add(dualSpotlights);
    root.add(volumetricCones);

    var coneLength = options.beamLength || 11.5;
    var coneGeo = new THREE.CylinderGeometry(0.11, 2.55, coneLength, 24, 1, true);
    // Orient cone so narrow tip is at local (0,0,0) and wide beam extends along +X
    coneGeo.translate(0, -coneLength * 0.5, 0);
    coneGeo.rotateZ(Math.PI * 0.5);

    // Vertex alpha falloff along beam length for smooth volumetric underwater falloff
    var cPos = coneGeo.attributes.position;
    var cCols = new Float32Array(cPos.count * 3);
    var beamTint = new THREE.Color(0xbae6fd);
    for (var cv = 0; cv < cPos.count; cv++) {
      var distAlong = Math.max(0, Math.min(1, cPos.getX(cv) / coneLength));
      var falloff = Math.pow(1 - distAlong, 1.85);
      cCols[cv * 3] = beamTint.r * falloff;
      cCols[cv * 3 + 1] = beamTint.g * falloff;
      cCols[cv * 3 + 2] = beamTint.b * falloff;
    }
    coneGeo.setAttribute('color', new THREE.BufferAttribute(cCols, 3));

    var coneMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      opacity: options.beamOpacity !== undefined ? options.beamOpacity : 0.22,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });

    var lampZOffsets = [0.54, -0.54];
    for (var sp = 0; sp < 2; sp++) {
      var lz = lampZOffsets[sp];
      var lampPod = new THREE.Group();
      lampPod.position.set(0.95, 0.44, lz);
      // Aim slightly downward onto seabed / cable
      lampPod.rotation.z = -0.24;
      lampPod.rotation.y = lz > 0 ? -0.07 : 0.07;

      var lampBody = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 0.22, 14), frameDarkMat);
      lampBody.rotation.z = Math.PI * 0.5;
      lampPod.add(lampBody);

      var lensDisk = new THREE.Mesh(new THREE.CylinderGeometry(0.10, 0.10, 0.03, 14), ledLensMat);
      lensDisk.rotation.z = Math.PI * 0.5;
      lensDisk.position.x = 0.11;
      lampPod.add(lensDisk);

      // Real THREE.SpotLight
      var spot = new THREE.SpotLight(0xe0f2fe, options.spotlightIntensity !== undefined ? options.spotlightIntensity : 4.2, 28, 0.46, 0.65, 1.2);
      spot.position.set(0.12, 0, 0);
      var spotTarget = new THREE.Object3D();
      spotTarget.position.set(8.0, 0, 0);
      lampPod.add(spotTarget);
      spot.target = spotTarget;
      lampPod.add(spot);

      dualSpotlights.add(lampPod);

      // Matching Volumetric Light-Cone Mesh
      var beamMesh = new THREE.Mesh(coneGeo, coneMat);
      beamMesh.position.copy(lampPod.position);
      beamMesh.rotation.copy(lampPod.rotation);
      beamMesh.userData.__noShadow = true;
      volumetricCones.add(beamMesh);
    }

    enableShadows(root, true, true);

    return {
      group: root,
      root: root,
      parts: {
        root: root,
        hull: hull,
        thrusters: thrusters,
        manipulatorArmL: manipulatorArmL,
        manipulatorArmR: manipulatorArmR,
        cameraPod: cameraPod,
        dualSpotlights: dualSpotlights,
        volumetricCones: volumetricCones
      },
      update: function (t) {
        // Spin ducted thruster rotors deterministically
        for (var i = 0; i < propellerRotors.length; i++) {
          var dir = (i % 2 === 0) ? 1 : -1;
          propellerRotors[i].rotation.x = t * 18.0 * dir;
        }
        // Subtle ROV hover stabilization micro-bob & strobe pulse
        strobeMat.emissiveIntensity = 0.6 + 2.4 * Math.pow(Math.max(0, Math.sin(t * 3.2)), 6);
        if (options.autoHover !== false) {
          cameraPod.rotation.y = Math.sin(t * 0.7) * 0.12;
        }
      }
    };
  }

  // ==========================================================================
  // 5. STYLIZED DOCUMENTARY HUMAN RIG (`createStylizedHumanRig`)
  // ==========================================================================
  function createStylizedHumanRig(options) {
    options = options || {};
    var THREE = global.THREE;
    var preset = options.preset || (options.stage && options.stage.presetName) || 'fern-noir';

    // Feet at y = 0, facing +Z, ~1.80 units tall
    var root = new THREE.Group();
    root.name = 'StylizedHumanRig';

    var skinMat = makeMat({
      color: options.skinColor !== undefined ? options.skinColor : 0xcbd5e1,
      roughness: 0.62,
      metalness: 0.08
    }, preset);

    var jacketMat = makeMat({
      color: options.jacketColor !== undefined ? options.jacketColor : 0x1e293b,
      roughness: 0.72,
      metalness: 0.15
    }, preset);

    var shirtMat = makeMat({
      color: options.shirtColor !== undefined ? options.shirtColor : 0x0f172a,
      roughness: 0.65,
      metalness: 0.1
    }, preset);

    var trouserMat = makeMat({
      color: options.trouserColor !== undefined ? options.trouserColor : 0x0f172a,
      roughness: 0.78,
      metalness: 0.1
    }, preset);

    var visorMat = new THREE.MeshStandardMaterial({
      color: 0x0ea5e9,
      emissive: 0x22d3ee,
      emissiveIntensity: 0.95,
      roughness: 0.12,
      metalness: 0.3,
      transparent: true,
      opacity: 0.85
    });

    function makeLimbCapsule(radius, len, mat) {
      if (THREE.CapsuleGeometry) {
        return new THREE.Mesh(new THREE.CapsuleGeometry(radius, len, 6, 12), mat);
      }
      return new THREE.Mesh(new THREE.CylinderGeometry(radius, radius * 0.9, len + radius * 2, 12), mat);
    }

    var pelvis = new THREE.Group();
    pelvis.position.set(0, 0.94, 0);
    root.add(pelvis);

    var pelvisMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.155, 0.135, 0.18, 12), trouserMat);
    pelvis.add(pelvisMesh);

    // Torso & Tailored Documentary Jacket
    var torso = new THREE.Group();
    torso.position.set(0, 0.08, 0);
    pelvis.add(torso);

    var chestMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.20, 0.155, 0.48, 12), jacketMat);
    chestMesh.position.y = 0.24;
    chestMesh.scale.set(1.14, 1, 0.76);
    torso.add(chestMesh);

    // Inner shirt V-panel & subtle glowing ID/telemetry lapel badge
    var shirtPanel = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.36, 0.25), shirtMat);
    shirtPanel.position.set(0, 0.28, 0.03);
    torso.add(shirtPanel);

    var badgeMesh = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.022, 0.02), visorMat);
    badgeMesh.position.set(0.11, 0.36, 0.145);
    torso.add(badgeMesh);

    // Neck & Architectural Faceless Head + Rim-Lit Visor / Glasses
    var neck = new THREE.Group();
    neck.position.set(0, 0.50, 0);
    torso.add(neck);

    var neckCyl = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 0.10, 10), skinMat);
    neckCyl.position.y = 0.04;
    neck.add(neckCyl);

    var head = new THREE.Group();
    head.position.set(0, 0.10, 0);
    neck.add(head);

    var cranium = makeLimbCapsule(0.105, 0.075, skinMat);
    cranium.position.y = 0.12;
    cranium.scale.set(0.94, 1.05, 1.02);
    head.add(cranium);

    // Rim-lit visor option
    var visor = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.052, 0.12), visorMat);
    visor.position.set(0, 0.135, 0.065);
    visor.visible = Boolean(options.visor);
    head.add(visor);

    // Minimalist documentary glasses option (enabled by default unless visor is active)
    var glasses = new THREE.Group();
    glasses.position.set(0, 0.135, 0.105);
    var frameRimMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.45,
      metalness: 0.8,
      roughness: 0.2
    });
    var lensL = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.038, 0.012), frameRimMat);
    lensL.position.x = 0.046;
    var lensR = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.038, 0.012), frameRimMat);
    lensR.position.x = -0.046;
    var bridge = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.008, 0.01), frameRimMat);
    glasses.add(lensL, lensR, bridge);
    glasses.visible = options.glasses !== undefined ? Boolean(options.glasses) : !options.visor;
    head.add(glasses);

    // Articulated Arms (`shoulder -> elbow -> hand`)
    function buildArm(sideSign) {
      var shoulder = new THREE.Group();
      shoulder.position.set(sideSign * 0.245, 0.44, 0);
      torso.add(shoulder);

      var upperMesh = makeLimbCapsule(0.052, 0.22, jacketMat);
      upperMesh.position.y = -0.13;
      shoulder.add(upperMesh);

      var elbow = new THREE.Group();
      elbow.position.set(0, -0.27, 0);
      shoulder.add(elbow);

      var foreMesh = makeLimbCapsule(0.044, 0.21, jacketMat);
      foreMesh.position.y = -0.12;
      elbow.add(foreMesh);

      var hand = new THREE.Group();
      hand.position.set(0, -0.25, 0);
      elbow.add(hand);

      var palm = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.09, 0.065), skinMat);
      palm.position.y = -0.04;
      hand.add(palm);

      return { shoulder: shoulder, elbow: elbow, hand: hand };
    }

    var armL = buildArm(1);
    var armR = buildArm(-1);

    // Articulated Legs (`hip -> knee -> foot`)
    function buildLeg(sideSign) {
      var hip = new THREE.Group();
      hip.position.set(sideSign * 0.10, -0.04, 0);
      pelvis.add(hip);

      var thighMesh = makeLimbCapsule(0.068, 0.34, trouserMat);
      thighMesh.position.y = -0.21;
      hip.add(thighMesh);

      var knee = new THREE.Group();
      knee.position.set(0, -0.43, 0);
      hip.add(knee);

      var shinMesh = makeLimbCapsule(0.054, 0.34, trouserMat);
      shinMesh.position.y = -0.21;
      knee.add(shinMesh);

      var foot = new THREE.Group();
      foot.position.set(0, -0.43, 0);
      knee.add(foot);

      var shoe = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.065, 0.21), shirtMat);
      shoe.position.set(0, -0.01, 0.045);
      foot.add(shoe);

      return { hip: hip, knee: knee, foot: foot };
    }

    var legL = buildLeg(1);
    var legR = buildLeg(-1);

    // Apply optional pose preset
    var pose = options.pose || 'standing';
    if (pose === 'console' || pose === 'typing') {
      armL.shoulder.rotation.x = -0.55;
      armL.elbow.rotation.x = -0.88;
      armR.shoulder.rotation.x = -0.55;
      armR.elbow.rotation.x = -0.88;
      head.rotation.x = 0.12;
    } else if (pose === 'inspecting') {
      armR.shoulder.rotation.x = -0.75;
      armR.elbow.rotation.x = -1.05;
      armL.shoulder.rotation.z = 0.12;
      head.rotation.x = 0.16;
    } else {
      armL.shoulder.rotation.z = 0.08;
      armR.shoulder.rotation.z = -0.08;
      armL.elbow.rotation.x = -0.14;
      armR.elbow.rotation.x = -0.14;
    }

    enableShadows(root, true, true);

    return {
      group: root,
      root: root,
      parts: {
        root: root,
        pelvis: pelvis,
        torso: torso,
        neck: neck,
        head: head,
        visor: visor,
        glasses: glasses,
        shoulderL: armL.shoulder,
        elbowL: armL.elbow,
        handL: armL.hand,
        shoulderR: armR.shoulder,
        elbowR: armR.elbow,
        handR: armR.hand,
        hipL: legL.hip,
        kneeL: legL.knee,
        footL: legL.foot,
        hipR: legR.hip,
        kneeR: legR.knee,
        footR: legR.foot
      },
      update: function (t) {
        if (options.autoIdle !== false) {
          torso.rotation.x = Math.sin(t * 1.35) * 0.016;
          head.rotation.y = Math.sin(t * 0.62) * 0.055;
        }
      }
    };
  }

  // ==========================================================================
  // 6. GLOBAL SUBSEA NETWORK DIORAMA (`createGlobalNetworkDiorama`)
  // ==========================================================================
  function createGlobalNetworkDiorama(options) {
    options = options || {};
    var THREE = global.THREE;
    var preset = options.preset || (options.stage && options.stage.presetName) || 'fern-noir';
    var R = options.radius || 4.4;

    var root = new THREE.Group();
    root.name = 'GlobalNetworkDiorama';

    function latLonToVec3(latDeg, lonDeg, rad) {
      var phi = (90 - latDeg) * (Math.PI / 180);
      var theta = (lonDeg + 180) * (Math.PI / 180);
      return new THREE.Vector3(
        -rad * Math.sin(phi) * Math.cos(theta),
        rad * Math.cos(phi),
        rad * Math.sin(phi) * Math.sin(theta)
      );
    }

    // 1. Abyssal Ocean Globe + Bathymetric Graticule
    var oceanMat = makeMat({
      color: preset === 'vox-editorial' ? 0x181816 : (preset === 'kurz-cel' ? 0x172554 : 0x071426),
      roughness: 0.68,
      metalness: 0.22
    }, preset);
    var oceanSphere = new THREE.Mesh(new THREE.SphereGeometry(R, 56, 40), oceanMat);
    root.add(oceanSphere);

    // Subtle lat/lon graticule lines
    var gratVerts = [];
    for (var lat = -60; lat <= 60; lat += 20) {
      for (var lon = -180; lon < 180; lon += 6) {
        var p0 = latLonToVec3(lat, lon, R * 1.002);
        var p1 = latLonToVec3(lat, lon + 6, R * 1.002);
        gratVerts.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z);
      }
    }
    for (var mLon = -180; mLon < 180; mLon += 30) {
      for (var mLat = -75; mLat < 75; mLat += 5) {
        var q0 = latLonToVec3(mLat, mLon, R * 1.002);
        var q1 = latLonToVec3(mLat + 5, mLon, R * 1.002);
        gratVerts.push(q0.x, q0.y, q0.z, q1.x, q1.y, q1.z);
      }
    }
    var gratGeo = new THREE.BufferGeometry();
    gratGeo.setAttribute('position', new THREE.Float32BufferAttribute(gratVerts, 3));
    var gratLines = new THREE.LineSegments(gratGeo, new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.14
    }));
    root.add(gratLines);

    // 2. Stylized Continental Coastlines (Real-World Simplified Lat/Lon Polygons)
    var continentPolygons = [
      // North America
      [[70,-162],[71,-130],[62,-95],[60,-65],[47,-53],[41,-70],[32,-81],[25,-80],[29,-95],[19,-96],[15,-84],[9,-79],[16,-98],[24,-110],[34,-120],[48,-125],[59,-140],[61,-165]],
      // South America
      [[11,-74],[10,-62],[2,-50],[-6,-35],[-16,-39],[-24,-46],[-35,-56],[-54,-68],[-52,-75],[-34,-72],[-18,-71],[-5,-81],[5,-77]],
      // Europe
      [[36,-9],[43,-9],[48,-4],[52,4],[58,8],[69,18],[70,30],[60,30],[46,30],[41,28],[38,23],[40,18],[44,12],[38,15],[43,4],[36,-5]],
      // UK
      [[50,-5],[54,-4],[58,-5],[57,-2],[51,1]],
      // Africa
      [[35,-6],[37,10],[32,32],[12,44],[11,51],[-2,41],[-15,40],[-26,33],[-34,25],[-34,18],[-18,12],[-5,12],[4,9],[5,-4],[15,-17],[28,-13]],
      // Asia
      [[32,35],[42,42],[45,60],[68,75],[72,115],[68,170],[55,160],[52,140],[40,128],[31,122],[22,114],[12,109],[2,103],[14,98],[22,89],[8,77],[24,67],[26,56],[13,45],[28,35]],
      // Japan
      [[31,130],[35,136],[41,141],[44,145],[36,140],[33,134]],
      // Australia
      [[-12,131],[-12,142],[-20,149],[-28,153],[-38,146],[-35,136],[-32,115],[-22,114],[-15,124]]
    ];

    var coastlines = new THREE.Group();
    var coastLineMat = new THREE.LineBasicMaterial({
      color: preset === 'vox-editorial' ? 0xe7e5e4 : 0x22d3ee,
      transparent: true,
      opacity: 0.78
    });
    var coastInnerMat = new THREE.LineBasicMaterial({
      color: preset === 'kurz-cel' ? 0xa855f7 : 0x0ea5e9,
      transparent: true,
      opacity: 0.28
    });

    for (var cp = 0; cp < continentPolygons.length; cp++) {
      var ring = continentPolygons[cp];
      var ringPts = [];
      var innerPts = [];
      // Subdivide each coastline edge along sphere surface so arcs stay above sphere
      for (var ri = 0; ri < ring.length; ri++) {
        var aPt = ring[ri];
        var bPt = ring[(ri + 1) % ring.length];
        var subSteps = 6;
        for (var ss = 0; ss < subSteps; ss++) {
          var f = ss / subSteps;
          var latI = aPt[0] + (bPt[0] - aPt[0]) * f;
          var lonI = aPt[1] + (bPt[1] - aPt[1]) * f;
          ringPts.push(latLonToVec3(latI, lonI, R * 1.008));
          innerPts.push(latLonToVec3(latI, lonI, R * 1.003));
        }
      }
      ringPts.push(ringPts[0].clone());
      innerPts.push(innerPts[0].clone());

      var cGeo = new THREE.BufferGeometry().setFromPoints(ringPts);
      coastlines.add(new THREE.Line(cGeo, coastLineMat));
      var cGeo2 = new THREE.BufferGeometry().setFromPoints(innerPts);
      coastlines.add(new THREE.Line(cGeo2, coastInnerMat));
    }
    root.add(coastlines);

    // 3. Coastal Cable Landing Stations & Subsea Fiber-Optic Spline Arcs
    var stations = {
      nyc:   [40.7,  -74.0],
      mia:   [25.8,  -80.2],
      for:   [-3.7,  -38.5],
      lon:   [50.1,   -5.5], // Cornwall / Bude UK hub
      mrs:   [43.3,    5.4], // Marseille hub
      cai:   [30.0,   32.5], // Suez corridor
      los:   [ 6.4,    3.4], // Lagos
      cpt:   [-33.9,  18.4], // Cape Town
      bom:   [19.0,   72.8], // Mumbai
      sin:   [ 1.3,  103.8], // Singapore
      tyo:   [35.6,  139.8], // Tokyo
      syd:   [-33.8, 151.2], // Sydney
      sfo:   [37.7, -122.4], // California
      hnl:   [21.3, -157.8]  // Hawaii hub
    };

    var landingStations = new THREE.Group();
    var nodeMat = new THREE.MeshStandardMaterial({
      color: 0xfef08a,
      emissive: 0xf59e0b,
      emissiveIntensity: 2.2
    });
    var nodeGeo = new THREE.SphereGeometry(R * 0.017, 10, 10);

    var stationKeys = Object.keys(stations);
    for (var sk = 0; sk < stationKeys.length; sk++) {
      var coord = stations[stationKeys[sk]];
      var nodeMesh = new THREE.Mesh(nodeGeo, nodeMat);
      nodeMesh.position.copy(latLonToVec3(coord[0], coord[1], R * 1.014));
      nodeMesh.userData.__noShadow = true;
      landingStations.add(nodeMesh);
    }
    root.add(landingStations);

    // Subsea Cable Routes (Great-circle / waypoint submarine splines hugging ocean floor)
    var cableRoutes = [
      ['nyc', 'lon'],
      ['nyc', 'mrs'],
      ['mia', 'for'],
      ['for', 'los'],
      ['for', 'mrs'],
      ['lon', 'los'],
      ['los', 'cpt'],
      ['mrs', 'cai'],
      ['cai', 'bom'],
      ['cpt', 'bom'],
      ['bom', 'sin'],
      ['sin', 'tyo'],
      ['sin', 'syd'],
      ['tyo', 'hnl'],
      ['hnl', 'sfo'],
      ['syd', 'hnl']
    ];

    var subseaCables = new THREE.Group();
    var cablePulses = new THREE.Group();
    var routeCurves = [];

    var cableTubeMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0284c7,
      emissiveIntensity: 1.35,
      roughness: 0.25
    });
    var pulseDotMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
    var pulseDotGeo = new THREE.SphereGeometry(R * 0.019, 8, 8);

    for (var cr = 0; cr < cableRoutes.length; cr++) {
      var cA = stations[cableRoutes[cr][0]];
      var cB = stations[cableRoutes[cr][1]];
      var vA = latLonToVec3(cA[0], cA[1], 1).normalize();
      var vB = latLonToVec3(cB[0], cB[1], 1).normalize();

      var arcPts = [];
      var arcSegs = 24;
      for (var as = 0; as <= arcSegs; as++) {
        var u = as / arcSegs;
        var interp = new THREE.Vector3().copy(vA).lerp(vB, u).normalize();
        // Hug ocean surface closely (subsea cables, not high parabolic arcs!)
        var elev = R * (1.012 + Math.sin(u * Math.PI) * 0.012);
        arcPts.push(interp.multiplyScalar(elev));
      }
      var curve = new THREE.CatmullRomCurve3(arcPts);
      var tubeGeo = new THREE.TubeGeometry(curve, 26, R * 0.0055, 6, false);
      var tubeMesh = new THREE.Mesh(tubeGeo, cableTubeMat);
      tubeMesh.userData.__noShadow = true;
      subseaCables.add(tubeMesh);

      var pulseDot = new THREE.Mesh(pulseDotGeo, pulseDotMat);
      pulseDot.userData.__noShadow = true;
      cablePulses.add(pulseDot);

      routeCurves.push({
        curve: curve,
        pulse: pulseDot,
        speed: 0.28 + (cr % 4) * 0.08,
        phase: (cr * 0.19) % 1
      });
    }
    root.add(subseaCables);
    root.add(cablePulses);

    // 4. High-Altitude Satellite Orbit Rings (for scale contrast vs subsea cables)
    var orbitRings = new THREE.Group();
    var satellites = new THREE.Group();
    var satTrackData = [];

    var orbitMat = new THREE.LineBasicMaterial({
      color: 0x94a3b8,
      transparent: true,
      opacity: 0.24
    });
    var satBodyMat = makeMat({ color: 0xe2e8f0, metalness: 0.8, roughness: 0.25 }, preset);
    var satWingMat = makeMat({ color: 0x1d4ed8, metalness: 0.6, roughness: 0.3 }, preset);

    var orbitConfigs = [
      { rad: R * 1.42, tiltX: 0.42, tiltZ: 0.25, speed: 0.24 },
      { rad: R * 1.54, tiltX: -0.58, tiltZ: 0.38, speed: -0.19 },
      { rad: R * 1.64, tiltX: 0.15, tiltZ: -0.72, speed: 0.15 }
    ];

    for (var oi = 0; oi < orbitConfigs.length; oi++) {
      var oc = orbitConfigs[oi];
      var oGroup = new THREE.Group();
      oGroup.rotation.set(oc.tiltX, 0, oc.tiltZ);

      var ringCirclePts = [];
      for (var deg = 0; deg <= 96; deg++) {
        var ang = (deg / 96) * Math.PI * 2;
        ringCirclePts.push(new THREE.Vector3(Math.cos(ang) * oc.rad, 0, Math.sin(ang) * oc.rad));
      }
      oGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(ringCirclePts), orbitMat));

      // Miniature satellite on orbit ring
      var sat = new THREE.Group();
      sat.add(new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, 0.14), satBodyMat));
      var wings = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.02, 0.16), satWingMat);
      sat.add(wings);
      oGroup.add(sat);

      orbitRings.add(oGroup);
      satTrackData.push({ sat: sat, rad: oc.rad, speed: oc.speed, phase: oi * 2.1 });
    }
    root.add(orbitRings);

    return {
      group: root,
      root: root,
      latLonToVec3: function (lat, lon, altFactor) {
        return latLonToVec3(lat, lon, R * (altFactor || 1.015));
      },
      parts: {
        root: root,
        oceanSphere: oceanSphere,
        continents: coastlines,
        coastlines: coastlines,
        landingStations: landingStations,
        subseaCables: subseaCables,
        cables: subseaCables,
        cablePulses: cablePulses,
        orbitRings: orbitRings,
        satellites: satellites
      },
      update: function (t) {
        if (options.autoRotate !== false) {
          var rotSpeed = options.rotateSpeed !== undefined ? options.rotateSpeed : 0.065;
          root.rotation.y = (options.initialLon || 0.45) + t * rotSpeed;
        }
        // Animate subsea fiber data packets along great-circle seabed splines
        for (var i = 0; i < routeCurves.length; i++) {
          var rc = routeCurves[i];
          var u = ((t * rc.speed + rc.phase) % 1 + 1) % 1;
          rc.curve.getPoint(u, rc.pulse.position);
        }
        // Animate orbital satellites
        for (var s = 0; s < satTrackData.length; s++) {
          var st = satTrackData[s];
          var a = t * st.speed + st.phase;
          st.sat.position.set(Math.cos(a) * st.rad, 0, Math.sin(a) * st.rad);
          st.sat.rotation.y = -a;
        }
      }
    };
  }

  // ==========================================================================
  // 7. UNIFIED NORMALIZED UNIT-SPACE RIGGING, MECHANICAL CUTAWAY & CHARACTER 3D
  //    (`anchorBaseAtY0`, `springStep`, `createMechanicalRig`, `makeCharacter3D`)
  // ==========================================================================

  /**
   * Closed-form underdamped 2nd-order spring-damper step response `f(t)` (100% hf-seek stateless!).
   * Returns 0 for `t <= startT`, overshoots & rings down smoothly to 1.0 for `t > startT`.
   */
  function springStep(t, startT, opts) {
    opts = opts || {};
    var dt = (Number(t) || 0) - (Number(startT) || 0);
    if (dt <= 0) return 0;
    var omega = opts.omega !== undefined ? Math.max(0.5, opts.omega) : 13.5;
    var zeta = opts.zeta !== undefined ? Math.max(0.08, Math.min(0.99, opts.zeta)) : 0.42;
    var omegaD = omega * Math.sqrt(1 - zeta * zeta);
    var decay = Math.exp(-zeta * omega * dt);
    var resp = 1 - decay * (Math.cos(omegaD * dt) + (zeta / Math.sqrt(1 - zeta * zeta)) * Math.sin(omegaD * dt));
    return resp;
  }

  /**
   * Enforces the Normalized Unit-Space Rig Contract:
   *   1. Shifts direct children of `assemblyGroup` so rest-pose bounding base rests strictly at `y = 0.000`.
   *   2. Applies uniform scale `s` (`rootGroup.scale.setScalar(s)`).
   */
  function anchorBaseAtY0(rootGroup, assemblyGroup, uniformScale) {
    var THREE = global.THREE;
    var target = assemblyGroup || rootGroup;
    rootGroup.scale.set(1, 1, 1);
    rootGroup.updateMatrixWorld(true);
    var box = new THREE.Box3().setFromObject(target);
    if (!box.isEmpty() && isFinite(box.min.y)) {
      target.position.y -= box.min.y;
    }
    var s = (typeof uniformScale === 'number' && isFinite(uniformScale) && uniformScale > 0) ? uniformScale : 1.0;
    rootGroup.scale.setScalar(s);
    rootGroup.updateMatrixWorld(true);
    return new THREE.Box3().setFromObject(rootGroup);
  }

  /**
   * Procedural extruded involute-style toothed gear wheel mesh (`buildGearMesh`).
   */
  function buildGearMesh(gearOpts) {
    gearOpts = gearOpts || {};
    var THREE = global.THREE;
    var teeth = Math.max(6, Math.round(gearOpts.teeth || 16));
    var pitchR = gearOpts.radius || 0.36;
    var addendum = pitchR * 0.11;
    var dedendum = pitchR * 0.12;
    var outerR = pitchR + addendum;
    var rootR = Math.max(0.05, pitchR - dedendum);
    var boreR = gearOpts.boreRadius !== undefined ? gearOpts.boreRadius : (rootR * 0.34);
    var thickness = gearOpts.thickness || 0.11;

    var shape = new THREE.Shape();
    var step = (Math.PI * 2) / teeth;
    for (var i = 0; i < teeth; i++) {
      var a0 = i * step;
      var a1 = a0 + step * 0.18;
      var a2 = a0 + step * 0.32;
      var a3 = a0 + step * 0.56;
      var a4 = a0 + step * 0.70;
      if (i === 0) {
        shape.moveTo(Math.cos(a0) * rootR, Math.sin(a0) * rootR);
      } else {
        shape.lineTo(Math.cos(a0) * rootR, Math.sin(a0) * rootR);
      }
      shape.lineTo(Math.cos(a1) * rootR, Math.sin(a1) * rootR);
      shape.lineTo(Math.cos(a2) * outerR, Math.sin(a2) * outerR);
      shape.lineTo(Math.cos(a3) * outerR, Math.sin(a3) * outerR);
      shape.lineTo(Math.cos(a4) * rootR, Math.sin(a4) * rootR);
    }
    shape.closePath();

    if (boreR > 0.01 && boreR < rootR * 0.85) {
      var hole = new THREE.Path();
      hole.absarc(0, 0, boreR, 0, Math.PI * 2, true);
      shape.holes.push(hole);
    }

    var geo = new THREE.ExtrudeGeometry(shape, {
      depth: thickness,
      bevelEnabled: true,
      bevelSegments: 2,
      steps: 1,
      bevelSize: Math.min(0.012, thickness * 0.1),
      bevelThickness: Math.min(0.012, thickness * 0.1)
    });
    geo.translate(0, 0, -thickness * 0.5);
    var mesh = new THREE.Mesh(geo, gearOpts.material || new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.85, roughness: 0.3 }));
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  /**
   * Declarative Articulated Mechanical & Explainer Rig Builder (`createMechanicalRig(partsSpec, options)`).
   * Supports:
   *   - Hierarchical parent-child `THREE.Group` pivot nodes anchored at `y = 0` and uniformly scaled by `s`.
   *   - `hinge`, `piston`, `gear`, and `spring` joints driven purely by `f(t)`.
   *   - Deterministic `explode(progress)` disassembly along per-part `explodeOffset` vectors (+ stagger).
   *   - Synchronized `THREE.Plane` cutaway clipping planes (`setCutaway(progress)`).
   */
  function createMechanicalRig(partsSpec, options) {
    partsSpec = partsSpec || {};
    options = options || {};
    var THREE = global.THREE;
    var root = new THREE.Group();
    root.name = partsSpec.name || options.name || 'MechanicalRig';

    var assembly = new THREE.Group();
    assembly.name = root.name + '_Assembly';
    root.add(assembly);

    var nArr = partsSpec.cutawayNormal || [0, 0, -1];
    var cutNormal = new THREE.Vector3(nArr[0], nArr[1], nArr[2]).normalize();
    var cutRange = partsSpec.cutawayRange || [-0.75, 0.85]; // [fullyOpenConstant, fullyClosedConstant]
    var cutPlane = new THREE.Plane(cutNormal.clone(), cutRange[1]);

    var pivots = { root: assembly };
    var partRecords = [];
    var shellMaterials = [];
    var specList = Array.isArray(partsSpec.parts) ? partsSpec.parts : [];

    for (var i = 0; i < specList.length; i++) {
      var ps = specList[i];
      if (!ps || !ps.id) continue;

      var parentGroup = (ps.parent && pivots[ps.parent]) ? pivots[ps.parent] : assembly;
      var pivotGroup = new THREE.Group();
      pivotGroup.name = 'pivot_' + ps.id;
      var pv = Array.isArray(ps.pivot) ? ps.pivot : [0, 0, 0];
      pivotGroup.position.set(pv[0] || 0, pv[1] || 0, pv[2] || 0);

      var explodeNode = new THREE.Group();
      explodeNode.name = 'explode_' + ps.id;
      pivotGroup.add(explodeNode);

      var jointNode = new THREE.Group();
      jointNode.name = 'joint_' + ps.id;
      if (Array.isArray(ps.restRotation)) {
        jointNode.rotation.set(ps.restRotation[0] || 0, ps.restRotation[1] || 0, ps.restRotation[2] || 0);
      }
      explodeNode.add(jointNode);

      var contentObj = ps.object3D || ps.mesh || null;
      if (typeof ps.build === 'function') {
        contentObj = ps.build(THREE);
      }
      if (contentObj) {
        if (ps.cutawayShell) {
          contentObj.traverse(function (child) {
            if (child.isMesh && child.material) {
              var clonedMat = child.material.clone();
              clonedMat.side = THREE.DoubleSide;
              clonedMat.clippingPlanes = [cutPlane];
              clonedMat.clipShadows = true;
              child.material = clonedMat;
              shellMaterials.push(clonedMat);
            }
          });
        }
        jointNode.add(contentObj);
      }

      parentGroup.add(pivotGroup);
      pivots[ps.id] = jointNode;

      partRecords.push({
        id: ps.id,
        spec: ps,
        pivotGroup: pivotGroup,
        explodeNode: explodeNode,
        jointNode: jointNode,
        basePivot: [pv[0] || 0, pv[1] || 0, pv[2] || 0],
        restRot: Array.isArray(ps.restRotation) ? ps.restRotation.slice() : [0, 0, 0],
        explodeOffset: Array.isArray(ps.explodeOffset) ? ps.explodeOffset.slice() : [0, 0, 0],
        explodeDelay: typeof ps.explodeDelay === 'number' ? Math.max(0, Math.min(0.65, ps.explodeDelay)) : 0,
        lastAngle: 0
      });
    }

    enableShadows(root, true, true);
    var uniformScale = options.scale !== undefined ? options.scale : (partsSpec.scale !== undefined ? partsSpec.scale : 1.0);
    anchorBaseAtY0(root, assembly, uniformScale);

    var _explodeProgress = options.explode !== undefined ? options.explode : 0;
    var _cutawayProgress = options.cutaway !== undefined ? options.cutaway : 0;
    var _partMap = {};
    for (var pi = 0; pi < partRecords.length; pi++) {
      _partMap[partRecords[pi].id] = partRecords[pi].jointNode;
    }
    _partMap.root = root;
    _partMap.assembly = assembly;

    function updateCutawayWorldPlane() {
      if (options.stage && options.stage.renderer) {
        options.stage.renderer.localClippingEnabled = true;
      }
      root.updateMatrixWorld(true);
      var p = Math.max(0, Math.min(1, _cutawayProgress));
      // Transform local plane into world space so cutaway stays locked to the rig even if rotated/scaled
      var localConst = cutRange[1] + (cutRange[0] - cutRange[1]) * p;
      var localPlane = new THREE.Plane(cutNormal.clone(), localConst);
      cutPlane.copy(localPlane).applyMatrix4(root.matrixWorld);
    }

    function setCutaway(progress) {
      _cutawayProgress = Math.max(0, Math.min(1, Number(progress) || 0));
      updateCutawayWorldPlane();
      return rigApi;
    }

    function explode(progress) {
      _explodeProgress = Math.max(0, Math.min(1.5, Number(progress) || 0));
      for (var k = 0; k < partRecords.length; k++) {
        var rec = partRecords[k];
        var span = Math.max(0.15, 1.0 - rec.explodeDelay);
        var localP = Math.max(0, Math.min(1.35, (_explodeProgress - rec.explodeDelay) / span));
        // Smooth cubic settle along per-part disassembly vector
        var eased = localP <= 1 ? (1 - Math.pow(1 - localP, 3)) : localP;
        rec.explodeNode.position.set(
          rec.explodeOffset[0] * eased,
          rec.explodeOffset[1] * eased,
          rec.explodeOffset[2] * eased
        );
      }
      root.updateMatrixWorld(true);
      updateCutawayWorldPlane();
      return rigApi;
    }

    function updateJointsAtTime(t) {
      var time = Number(t) || 0;
      var angleLookup = {};

      for (var k = 0; k < partRecords.length; k++) {
        var rec = partRecords[k];
        var j = rec.spec.joint;
        rec.jointNode.position.set(0, 0, 0);
        rec.jointNode.rotation.set(rec.restRot[0], rec.restRot[1], rec.restRot[2]);

        if (!j) continue;
        var axis = (j.axis || 'z').toLowerCase();

        if (j.type === 'gear') {
          var angle = 0;
          if (j.driver && angleLookup[j.driver] !== undefined) {
            var ratio = (j.driverTeeth && j.teeth) ? (j.driverTeeth / j.teeth) : (j.ratio || 1);
            angle = -angleLookup[j.driver] * ratio + (j.phaseOffset || 0);
          } else {
            var rpm = j.rpm !== undefined ? j.rpm : 24;
            angle = time * ((rpm * Math.PI * 2) / 60) + (j.phaseOffset || 0);
          }
          rec.jointNode.rotation[axis] = rec.restRot[axis === 'x' ? 0 : (axis === 'y' ? 1 : 2)] + angle;
          angleLookup[rec.id] = angle;
        } else if (j.type === 'hinge') {
          var minRad = ((j.minDeg !== undefined ? j.minDeg : -25) * Math.PI) / 180;
          var maxRad = ((j.maxDeg !== undefined ? j.maxDeg : 25) * Math.PI) / 180;
          var hVal;
          if (typeof j.fn === 'function') {
            hVal = j.fn(time);
          } else if (j.springAt !== undefined) {
            var sp = springStep(time, j.springAt, { omega: j.omega || 14, zeta: j.zeta || 0.38 });
            hVal = minRad + (maxRad - minRad) * sp;
          } else {
            var s = 0.5 + 0.5 * Math.sin(time * (j.speed || 2.2) + (j.phase || 0));
            hVal = minRad + (maxRad - minRad) * s;
          }
          rec.jointNode.rotation[axis] = rec.restRot[axis === 'x' ? 0 : (axis === 'y' ? 1 : 2)] + hVal;
          angleLookup[rec.id] = hVal;
        } else if (j.type === 'piston') {
          var stroke = j.stroke !== undefined ? j.stroke : 0.28;
          var disp = 0;
          if (j.driver && angleLookup[j.driver] !== undefined) {
            // Exact crank-slider analytical kinematics: x(theta)
            var theta = angleLookup[j.driver];
            var r = stroke * 0.5;
            var rodL = Math.max(r * 2.2, j.rodLength || (stroke * 1.6));
            var sinT = Math.sin(theta);
            disp = r * Math.cos(theta) + Math.sqrt(Math.max(0.0001, rodL * rodL - r * r * sinT * sinT)) - rodL;
          } else {
            disp = Math.sin(time * (j.speed || 4.0) + (j.phase || 0)) * (stroke * 0.5);
          }
          rec.jointNode.position[axis] = disp;
        } else if (j.type === 'spring') {
          var spU = springStep(time, j.triggerAt !== undefined ? j.triggerAt : 0.4, { omega: j.omega || 15, zeta: j.zeta || 0.34 });
          if (j.mode === 'translate') {
            rec.jointNode.position[axis] = (j.distance || 0.3) * spU;
          } else {
            var deg = (j.angleDeg !== undefined ? j.angleDeg : 45) * (Math.PI / 180);
            rec.jointNode.rotation[axis] = deg * spU;
          }
        }
      }

      updateCutawayWorldPlane();
    }

    explode(_explodeProgress);
    setCutaway(_cutawayProgress);

    var rigApi = {
      isMechanicalRig: true,
      group: root,
      root: root,
      parts: _partMap,
      pivots: pivots,
      cutawayPlane: cutPlane,
      explode: explode,
      setCutaway: setCutaway,
      getBounds: function () {
        root.updateMatrixWorld(true);
        return new THREE.Box3().setFromObject(root);
      },
      update: updateJointsAtTime
    };

    return rigApi;
  }

  /**
   * Ready-to-spawn Art-Directed Hero Mechanical Cutaway Actor (`createMechanicalCutawayRig`).
   * Built via `createMechanicalRig`: grounded `y = 0` plinth, split cutaway pressure casing,
   * meshing 16T/24T titanium gears, crank-driven copper HVDC piston, and spring-hinged inspection hatch!
   */
  function createMechanicalCutawayRig(options) {
    options = options || {};
    var THREE = global.THREE;
    var preset = options.preset || (options.stage && options.stage.presetName) || 'fern-noir';

    var plinthMat = makeMat({ color: 0x0f172a, roughness: 0.65, metalness: 0.45 }, preset);
    var casingMat = makeMat({ color: 0x1e293b, roughness: 0.42, metalness: 0.68 }, preset);
    var flangeMat = makeMat({ color: 0x475569, roughness: 0.34, metalness: 0.82 }, preset);
    var driveGearMat = makeMat({ color: 0xf59e0b, roughness: 0.28, metalness: 0.88 }, preset);
    var drivenGearMat = makeMat({ color: 0x94a3b8, roughness: 0.26, metalness: 0.88 }, preset);
    var copperPistonMat = makeMat({ color: 0xd97706, roughness: 0.22, metalness: 0.92, emissive: 0x7c2d12, emissiveIntensity: 0.16 }, preset);
    var coreGlowMat = new THREE.MeshStandardMaterial({
      color: 0x67e8f9,
      emissive: 0x22d3ee,
      emissiveIntensity: 1.9,
      roughness: 0.15,
      metalness: 0.1
    });

    var spec = {
      name: 'MechanicalCutawayRig',
      scale: options.scale !== undefined ? options.scale : 1.0,
      cutawayNormal: [0, 0, -1],
      cutawayRange: [-0.55, 0.72],
      parts: [
        {
          id: 'basePlinth',
          pivot: [0, 0, 0],
          explodeOffset: [0, 0, 0],
          build: function (T) {
            var g = new T.Group();
            var slab = new T.Mesh(new T.BoxGeometry(1.90, 0.16, 1.16), plinthMat);
            slab.position.y = 0.08;
            g.add(slab);
            var cradleL = new T.Mesh(new T.BoxGeometry(0.18, 0.56, 0.86), flangeMat);
            cradleL.position.set(-0.68, 0.44, 0);
            var cradleR = new T.Mesh(new T.BoxGeometry(0.18, 0.56, 0.86), flangeMat);
            cradleR.position.set(0.68, 0.44, 0);
            g.add(cradleL, cradleR);
            return g;
          }
        },
        {
          id: 'rearHousing',
          parent: 'basePlinth',
          pivot: [0, 0.78, 0],
          explodeOffset: [0, 0.08, -0.58],
          explodeDelay: 0.05,
          build: function (T) {
            var geo = new T.CylinderGeometry(0.56, 0.56, 1.52, 32, 1, false, Math.PI * 0.5, Math.PI);
            geo.rotateZ(Math.PI * 0.5);
            return new T.Mesh(geo, casingMat);
          }
        },
        {
          id: 'frontCutawayShell',
          parent: 'basePlinth',
          pivot: [0, 0.78, 0],
          cutawayShell: true,
          explodeOffset: [0, 0.22, 0.78],
          explodeDelay: 0.0,
          build: function (T) {
            var g = new T.Group();
            var geo = new T.CylinderGeometry(0.57, 0.57, 1.50, 32, 1, false, -Math.PI * 0.5, Math.PI);
            geo.rotateZ(Math.PI * 0.5);
            g.add(new T.Mesh(geo, casingMat));
            var ringL = new T.Mesh(new T.TorusGeometry(0.57, 0.035, 12, 36), flangeMat);
            ringL.rotation.y = Math.PI * 0.5;
            ringL.position.x = -0.74;
            var ringR = ringL.clone();
            ringR.position.x = 0.74;
            g.add(ringL, ringR);
            return g;
          }
        },
        {
          id: 'plasmaChamberCore',
          parent: 'basePlinth',
          pivot: [0.34, 0.78, 0],
          explodeOffset: [0.42, 0.32, 0],
          explodeDelay: 0.18,
          build: function (T) {
            var g = new T.Group();
            var coreCyl = new T.Mesh(new T.CylinderGeometry(0.20, 0.20, 0.62, 24), coreGlowMat);
            coreCyl.rotation.z = Math.PI * 0.5;
            g.add(coreCyl);
            for (var r = -1; r <= 1; r++) {
              var coil = new T.Mesh(new T.TorusGeometry(0.26, 0.025, 10, 28), copperPistonMat);
              coil.rotation.y = Math.PI * 0.5;
              coil.position.x = r * 0.19;
              g.add(coil);
            }
            return g;
          }
        },
        {
          id: 'driveGear16T',
          parent: 'basePlinth',
          pivot: [-0.42, 0.78, 0.08],
          explodeOffset: [-0.55, 0.16, 0.36],
          explodeDelay: 0.12,
          joint: { type: 'gear', axis: 'z', rpm: 36, teeth: 16 },
          build: function () {
            return buildGearMesh({ radius: 0.22, teeth: 16, thickness: 0.12, boreRadius: 0.055, material: driveGearMat });
          }
        },
        {
          id: 'drivenGear24T',
          parent: 'basePlinth',
          pivot: [-0.42, 1.32, 0.08],
          explodeOffset: [-0.55, 0.58, 0.36],
          explodeDelay: 0.15,
          joint: { type: 'gear', axis: 'z', driver: 'driveGear16T', driverTeeth: 16, teeth: 24, phaseOffset: 0.13 },
          build: function () {
            return buildGearMesh({ radius: 0.33, teeth: 24, thickness: 0.12, boreRadius: 0.065, material: drivenGearMat });
          }
        },
        {
          id: 'reciprocatingPiston',
          parent: 'basePlinth',
          pivot: [0.02, 0.78, 0.0],
          explodeOffset: [0.68, 0.05, 0.24],
          explodeDelay: 0.22,
          joint: { type: 'piston', axis: 'x', driver: 'driveGear16T', stroke: 0.34, rodLength: 0.58 },
          build: function (T) {
            var g = new T.Group();
            var head = new T.Mesh(new T.CylinderGeometry(0.175, 0.175, 0.18, 24), copperPistonMat);
            head.rotation.z = Math.PI * 0.5;
            head.position.x = 0.16;
            var rod = new T.Mesh(new T.CylinderGeometry(0.048, 0.048, 0.46, 14), flangeMat);
            rod.rotation.z = Math.PI * 0.5;
            rod.position.x = -0.10;
            g.add(head, rod);
            return g;
          }
        },
        {
          id: 'reliefHatch',
          parent: 'basePlinth',
          pivot: [0.15, 1.34, -0.18],
          explodeOffset: [0.15, 0.72, -0.20],
          explodeDelay: 0.08,
          joint: { type: 'hinge', axis: 'x', minDeg: 0, maxDeg: -42, springAt: options.hatchOpenAt !== undefined ? options.hatchOpenAt : 0.45, omega: 14, zeta: 0.36 },
          build: function (T) {
            var g = new T.Group();
            var lid = new T.Mesh(new T.BoxGeometry(0.56, 0.07, 0.38), driveGearMat);
            lid.position.set(0, 0.035, 0.19);
            g.add(lid);
            return g;
          }
        }
      ]
    };

    return createMechanicalRig(spec, options);
  }

  /**
   * Modular Option-Driven Parametric Character Factory (`makeCharacter3D(options)`).
   * - Strict Normalized Unit-Space Contract: shoe soles anchored at `y = 0.000`, uniform `scale`.
   * - Options: `build` (`slim`|`standard`|`athletic`|`stocky`|`tall`),
   *            `outfit` (`documentary-jacket`|`engineer-jumpsuit`|`lab-coat`|`tactical-suit`|`casual-hoodie`),
   *            `palette` (`{ skin, primary, secondary, trousers, shoes, accent }`),
   *            `pose` (preset string or joint rotation map), `glasses`, `visor`, `hardHat`.
   * - Exposes declarative `setPose(poseMap)`, deterministic `applyIdle(t)`, `applyGesture(t, kind)`,
   *   `applyWalkCycle(t, hz)`, and analytical 2-bone `solveArmIK(side, targetWorldVec3, poleVec3)`!
   */
  function makeCharacter3D(options) {
    options = options || {};
    var THREE = global.THREE;
    var preset = options.preset || (options.stage && options.stage.presetName) || 'fern-noir';
    var rawBuild = String(options.build || 'standard').toLowerCase();
    var buildAliases = { heavy: 'stocky', compact: 'stocky' };
    var buildName = buildAliases[rawBuild] || rawBuild;

    var rawOutfit = String(options.outfit || 'documentary-jacket').toLowerCase();
    var outfitAliases = {
      engineer: 'engineer-jumpsuit',
      jumpsuit: 'engineer-jumpsuit',
      scientist: 'lab-coat',
      doctor: 'lab-coat',
      lab: 'lab-coat',
      tactical: 'tactical-suit',
      hazmat: 'tactical-suit',
      suit: 'tactical-suit',
      casual: 'casual-hoodie',
      hoodie: 'casual-hoodie',
      jacket: 'documentary-jacket'
    };
    var outfitName = outfitAliases[rawOutfit] || rawOutfit;
    var pal = options.palette || {};

    var buildFactors = {
      slim:     { width: 0.88, height: 1.01, limb: 0.88 },
      standard: { width: 1.00, height: 1.00, limb: 1.00 },
      athletic: { width: 1.10, height: 1.02, limb: 1.06 },
      stocky:   { width: 1.18, height: 0.96, limb: 1.12 },
      tall:     { width: 0.96, height: 1.07, limb: 1.02 }
    };
    var bf = buildFactors[buildName] || buildFactors.standard;

    var outfitDefaults = {
      'documentary-jacket': { primary: 0x1e293b, secondary: 0x0f172a, trousers: 0x0f172a, shoes: 0x090d16, accent: 0x22d3ee },
      'engineer-jumpsuit':  { primary: 0xd97706, secondary: 0x1e293b, trousers: 0xb45309, shoes: 0x1c1917, accent: 0x38bdf8 },
      'lab-coat':           { primary: 0xe2e8f0, secondary: 0x1e3a8a, trousers: 0x1e293b, shoes: 0x0f172a, accent: 0x0ea5e9 },
      'tactical-suit':      { primary: 0x111827, secondary: 0x1f2937, trousers: 0x111827, shoes: 0x030712, accent: 0x10b981 },
      'casual-hoodie':      { primary: 0x334155, secondary: 0x0f172a, trousers: 0x1e293b, shoes: 0xe2e8f0, accent: 0xf59e0b }
    };
    var od = outfitDefaults[outfitName] || outfitDefaults['documentary-jacket'];

    function pickCol(custom, fallback) {
      return custom !== undefined ? custom : fallback;
    }

    var skinMat = makeMat({ color: pickCol(pal.skin !== undefined ? pal.skin : options.skinColor, 0xd6c7b8), roughness: 0.62, metalness: 0.06 }, preset);
    var primaryMat = makeMat({ color: pickCol(pal.primary !== undefined ? pal.primary : options.jacketColor, od.primary), roughness: 0.70, metalness: 0.14 }, preset);
    var secondaryMat = makeMat({ color: pickCol(pal.secondary !== undefined ? pal.secondary : options.shirtColor, od.secondary), roughness: 0.66, metalness: 0.12 }, preset);
    var trouserMat = makeMat({ color: pickCol(pal.trousers !== undefined ? pal.trousers : options.trouserColor, od.trousers), roughness: 0.78, metalness: 0.10 }, preset);
    var shoeMat = makeMat({ color: pickCol(pal.shoes, od.shoes), roughness: 0.55, metalness: 0.18 }, preset);
    var accentCol = pickCol(pal.accent, od.accent);
    var accentMat = new THREE.MeshStandardMaterial({
      color: accentCol,
      emissive: accentCol,
      emissiveIntensity: 0.85,
      roughness: 0.20,
      metalness: 0.35
    });

    function capsuleMesh(rad, len, mat) {
      if (THREE.CapsuleGeometry) {
        return new THREE.Mesh(new THREE.CapsuleGeometry(rad, len, 6, 14), mat);
      }
      return new THREE.Mesh(new THREE.CylinderGeometry(rad, rad * 0.92, len + rad * 2, 14), mat);
    }

    var root = new THREE.Group();
    root.name = options.name || 'Character3D';
    var assembly = new THREE.Group();
    root.add(assembly);

    // Exact segment lengths in metres so shoe soles sit at y = 0.000
    var thighLen = 0.42 * bf.height;
    var shinLen = 0.42 * bf.height;
    var shoeH = 0.065;
    var pelvisY = shoeH + shinLen + thighLen; // ~0.905m

    var pelvis = new THREE.Group();
    pelvis.name = 'pelvis';
    pelvis.position.set(0, pelvisY, 0);
    assembly.add(pelvis);

    var pelvisMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.15 * bf.width, 0.135 * bf.width, 0.17, 14), trouserMat);
    pelvis.add(pelvisMesh);

    if (outfitName === 'engineer-jumpsuit' || outfitName === 'tactical-suit') {
      var belt = new THREE.Mesh(new THREE.CylinderGeometry(0.158 * bf.width, 0.158 * bf.width, 0.048, 16), secondaryMat);
      belt.position.y = 0.065;
      pelvis.add(belt);
      var buckle = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.05, 0.03), accentMat);
      buckle.position.set(0, 0.065, 0.155 * bf.width);
      pelvis.add(buckle);
    }

    var spine = new THREE.Group();
    spine.name = 'spine';
    spine.position.set(0, 0.08, 0);
    pelvis.add(spine);

    var chest = new THREE.Group();
    chest.name = 'chest';
    chest.position.set(0, 0.04, 0);
    spine.add(chest);

    var torsoH = 0.47 * bf.height;
    var chestMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.195 * bf.width, 0.15 * bf.width, torsoH, 14), primaryMat);
    chestMesh.position.y = torsoH * 0.5;
    chestMesh.scale.set(1.14, 1, 0.76);
    chest.add(chestMesh);

    // Outfit-specific silhouettes
    var shirtPanel = new THREE.Mesh(new THREE.BoxGeometry(0.105 * bf.width, torsoH * 0.76, 0.245 * bf.width), secondaryMat);
    shirtPanel.position.set(0, torsoH * 0.56, 0.028);
    chest.add(shirtPanel);

    if (outfitName === 'lab-coat') {
      var coatSkirt = new THREE.Mesh(new THREE.CylinderGeometry(0.165 * bf.width, 0.205 * bf.width, 0.28, 14, 1, true, -Math.PI * 0.82, Math.PI * 1.64), primaryMat);
      coatSkirt.material = primaryMat.clone();
      coatSkirt.material.side = THREE.DoubleSide;
      coatSkirt.position.y = -0.10;
      chest.add(coatSkirt);
    } else if (outfitName === 'casual-hoodie') {
      var hoodCowl = new THREE.Mesh(new THREE.TorusGeometry(0.115 * bf.width, 0.038, 10, 20), primaryMat);
      hoodCowl.rotation.x = Math.PI * 0.58;
      hoodCowl.position.set(0, torsoH - 0.01, -0.04);
      chest.add(hoodCowl);
    }

    var badge = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.024, 0.02), accentMat);
    badge.position.set(0.11 * bf.width, torsoH * 0.74, 0.145 * bf.width);
    chest.add(badge);

    // Neck & Head
    var neck = new THREE.Group();
    neck.name = 'neck';
    neck.position.set(0, torsoH + 0.01, 0);
    chest.add(neck);
    var neckMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.054, 0.064, 0.09, 12), skinMat);
    neckMesh.position.y = 0.04;
    neck.add(neckMesh);

    var head = new THREE.Group();
    head.name = 'head';
    head.position.set(0, 0.09, 0);
    neck.add(head);

    var cranium = capsuleMesh(0.106, 0.075, skinMat);
    cranium.position.y = 0.12;
    cranium.scale.set(0.95, 1.05, 1.02);
    head.add(cranium);

    // Visor / Glasses / Hard-Hat accessories
    var visor = new THREE.Mesh(new THREE.BoxGeometry(0.192, 0.052, 0.12), accentMat);
    visor.position.set(0, 0.135, 0.065);
    visor.visible = Boolean(options.visor || pal.visor || outfitName === 'tactical-suit');
    head.add(visor);

    var glasses = new THREE.Group();
    glasses.position.set(0, 0.135, 0.106);
    var lensL = new THREE.Mesh(new THREE.BoxGeometry(0.066, 0.036, 0.012), accentMat);
    lensL.position.x = 0.045;
    var lensR = lensL.clone();
    lensR.position.x = -0.045;
    var gBridge = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.008, 0.01), accentMat);
    glasses.add(lensL, lensR, gBridge);
    glasses.visible = options.glasses !== undefined ? Boolean(options.glasses) : (!visor.visible && outfitName !== 'engineer-jumpsuit');
    head.add(glasses);

    var hardHat = new THREE.Group();
    var domeHat = new THREE.Mesh(new THREE.SphereGeometry(0.122, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), accentMat);
    domeHat.position.y = 0.165;
    var brim = new THREE.Mesh(new THREE.CylinderGeometry(0.135, 0.142, 0.016, 18), accentMat);
    brim.position.set(0, 0.165, 0.018);
    hardHat.add(domeHat, brim);
    hardHat.visible = options.hardHat !== undefined ? Boolean(options.hardHat) : (outfitName === 'engineer-jumpsuit');
    head.add(hardHat);

    // Arms (`shoulder -> elbow -> wrist/hand`)
    var upperArmLen = 0.27 * bf.height;
    var forearmLen = 0.25 * bf.height;

    function createArmChain(sideSign, suffix) {
      var shoulder = new THREE.Group();
      shoulder.name = 'shoulder' + suffix;
      shoulder.position.set(sideSign * 0.24 * bf.width, torsoH - 0.04, 0);
      chest.add(shoulder);

      var upper = capsuleMesh(0.050 * bf.limb, upperArmLen - 0.06, primaryMat);
      upper.position.y = -upperArmLen * 0.5;
      shoulder.add(upper);

      var elbow = new THREE.Group();
      elbow.name = 'elbow' + suffix;
      elbow.position.set(0, -upperArmLen, 0);
      shoulder.add(elbow);

      var fore = capsuleMesh(0.043 * bf.limb, forearmLen - 0.06, outfitName === 'engineer-jumpsuit' ? skinMat : primaryMat);
      fore.position.y = -forearmLen * 0.5;
      elbow.add(fore);

      var wrist = new THREE.Group();
      wrist.name = 'wrist' + suffix;
      wrist.position.set(0, -forearmLen, 0);
      elbow.add(wrist);

      var palm = new THREE.Mesh(new THREE.BoxGeometry(0.046 * bf.limb, 0.088, 0.064), skinMat);
      palm.position.y = -0.042;
      wrist.add(palm);

      return { shoulder: shoulder, elbow: elbow, wrist: wrist, hand: wrist };
    }

    var armL = createArmChain(1, 'L');
    var armR = createArmChain(-1, 'R');

    // Legs (`hip -> knee -> ankle/foot`)
    function createLegChain(sideSign, suffix) {
      var hip = new THREE.Group();
      hip.name = 'hip' + suffix;
      hip.position.set(sideSign * 0.102 * bf.width, 0, 0);
      pelvis.add(hip);

      var thigh = capsuleMesh(0.066 * bf.limb, thighLen - 0.09, trouserMat);
      thigh.position.y = -thighLen * 0.5;
      hip.add(thigh);

      var knee = new THREE.Group();
      knee.name = 'knee' + suffix;
      knee.position.set(0, -thighLen, 0);
      hip.add(knee);

      var shin = capsuleMesh(0.052 * bf.limb, shinLen - 0.09, trouserMat);
      shin.position.y = -shinLen * 0.5;
      knee.add(shin);

      var ankle = new THREE.Group();
      ankle.name = 'ankle' + suffix;
      ankle.position.set(0, -shinLen, 0);
      knee.add(ankle);

      var shoe = new THREE.Mesh(new THREE.BoxGeometry(0.096 * bf.limb, shoeH, 0.215), shoeMat);
      // Shoe bottom rests strictly at y = -shoeH relative to ankle -> y = 0.000 in assembly space!
      shoe.position.set(0, -shoeH * 0.5, 0.046);
      ankle.add(shoe);

      return { hip: hip, knee: knee, ankle: ankle, foot: ankle };
    }

    var legL = createLegChain(1, 'L');
    var legR = createLegChain(-1, 'R');

    var joints = {
      pelvis: pelvis,
      spine: spine,
      chest: chest,
      torso: chest,
      neck: neck,
      head: head,
      shoulderL: armL.shoulder,
      elbowL: armL.elbow,
      wristL: armL.wrist,
      handL: armL.hand,
      shoulderR: armR.shoulder,
      elbowR: armR.elbow,
      wristR: armR.wrist,
      handR: armR.hand,
      hipL: legL.hip,
      kneeL: legL.knee,
      ankleL: legL.ankle,
      footL: legL.foot,
      hipR: legR.hip,
      kneeR: legR.knee,
      ankleR: legR.ankle,
      footR: legR.foot
    };

    var NAMED_POSES_DEG = {
      neutral: {
        spine: [0, 0, 0], chest: [0, 0, 0], head: [0, 0, 0],
        shoulderL: [0, 0, 6], elbowL: [-10, 0, 0],
        shoulderR: [0, 0, -6], elbowR: [-10, 0, 0],
        hipL: [0, 0, 2], kneeL: [0, 0, 0], hipR: [0, 0, -2], kneeR: [0, 0, 0]
      },
      standing: {
        spine: [0, 0, 0], chest: [0, 0, 0], head: [0, 0, 0],
        shoulderL: [0, 0, 6], elbowL: [-10, 0, 0],
        shoulderR: [0, 0, -6], elbowR: [-10, 0, 0],
        hipL: [0, 0, 2], kneeL: [0, 0, 0], hipR: [0, 0, -2], kneeR: [0, 0, 0]
      },
      explaining: {
        spine: [2, -6, 0], chest: [3, -8, 0], head: [4, 10, 0],
        shoulderL: [-38, 14, 16], elbowL: [-52, 0, 0],
        shoulderR: [-52, -16, -18], elbowR: [-64, 0, 0],
        hipL: [-4, 0, 3], kneeL: [5, 0, 0], hipR: [3, 0, -3], kneeR: [0, 0, 0]
      },
      pointing: {
        spine: [0, -14, 0], chest: [0, -18, 0], head: [-4, 22, 0],
        shoulderL: [6, 0, 8], elbowL: [-16, 0, 0],
        shoulderR: [-78, -22, -12], elbowR: [-8, 0, 0],
        hipL: [-3, 0, 3], kneeL: [4, 0, 0], hipR: [4, 0, -3], kneeR: [0, 0, 0]
      },
      inspecting: {
        spine: [10, 4, 0], chest: [8, 6, 0], head: [14, -8, 0],
        shoulderL: [-22, 8, 10], elbowL: [-48, 0, 0],
        shoulderR: [-46, -10, -8], elbowR: [-66, 0, 0],
        hipL: [-5, 0, 2], kneeL: [8, 0, 0], hipR: [2, 0, -2], kneeR: [4, 0, 0]
      },
      console: {
        spine: [5, 0, 0], chest: [4, 0, 0], head: [8, 0, 0],
        shoulderL: [-34, 8, 6], elbowL: [-54, 0, 0],
        shoulderR: [-34, -8, -6], elbowR: [-54, 0, 0],
        hipL: [0, 0, 2], kneeL: [0, 0, 0], hipR: [0, 0, -2], kneeR: [0, 0, 0]
      },
      'crossed-arms': {
        spine: [-2, 5, 0], chest: [-2, 6, 0], head: [3, -6, 0],
        shoulderL: [-38, 32, -14], elbowL: [-92, 0, 0],
        shoulderR: [-38, -32, 14], elbowR: [-92, 0, 0],
        hipL: [0, 0, 3], kneeL: [0, 0, 0], hipR: [0, 0, -3], kneeR: [0, 0, 0]
      },
      'hero-stance': {
        spine: [-3, 8, 0], chest: [-4, 10, 0], head: [-2, -10, 0],
        shoulderL: [4, 0, 14], elbowL: [-20, 0, 0],
        shoulderR: [4, 0, -14], elbowR: [-20, 0, 0],
        hipL: [-4, 0, 6], kneeL: [4, 0, 0], hipR: [4, 0, -6], kneeR: [0, 0, 0]
      }
    };

    var _basePoseRad = {};

    function resetAllJoints() {
      var keys = Object.keys(joints);
      for (var i = 0; i < keys.length; i++) {
        joints[keys[i]].rotation.set(0, 0, 0);
      }
      pelvis.position.set(0, pelvisY, 0);
    }

    function setPose(poseNameOrMap, poseOpts) {
      poseOpts = poseOpts || {};
      var map = null;
      var inRadians = Boolean(poseOpts.units === 'rad' || poseOpts.rad === true);

      if (typeof poseNameOrMap === 'string') {
        map = NAMED_POSES_DEG[poseNameOrMap.toLowerCase()] || NAMED_POSES_DEG.neutral;
        inRadians = false;
      } else if (poseNameOrMap && typeof poseNameOrMap === 'object') {
        if (poseNameOrMap.base && NAMED_POSES_DEG[String(poseNameOrMap.base).toLowerCase()]) {
          map = Object.assign({}, NAMED_POSES_DEG[String(poseNameOrMap.base).toLowerCase()], poseNameOrMap);
        } else {
          map = Object.assign({}, NAMED_POSES_DEG.neutral, poseNameOrMap);
        }
        if (poseNameOrMap.units === 'rad') inRadians = true;
      } else {
        map = NAMED_POSES_DEG.neutral;
      }

      resetAllJoints();
      _basePoseRad = {};
      var conv = inRadians ? 1.0 : (Math.PI / 180);

      var jNames = Object.keys(map);
      for (var i = 0; i < jNames.length; i++) {
        var k = jNames[i];
        var jNode = joints[k];
        var val = map[k];
        if (!jNode || !Array.isArray(val)) continue;
        var rx = (Number(val[0]) || 0) * conv;
        var ry = (Number(val[1]) || 0) * conv;
        var rz = (Number(val[2]) || 0) * conv;
        jNode.rotation.set(rx, ry, rz);
        _basePoseRad[k] = [rx, ry, rz];
      }
      root.updateMatrixWorld(true);
      return charApi;
    }

    // Ground shoe soles strictly at y = 0.000 in neutral pose before applying active pose
    setPose('neutral');
    enableShadows(root, true, true);
    var uniformScale = options.scale !== undefined ? options.scale : 1.0;
    anchorBaseAtY0(root, assembly, uniformScale);

    if (options.pose) {
      setPose(options.pose);
    }

    function restoreBasePose() {
      pelvis.position.set(0, pelvisY, 0);
      var keys = Object.keys(joints);
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        var b = _basePoseRad[k];
        if (b) joints[k].rotation.set(b[0], b[1], b[2]);
        else joints[k].rotation.set(0, 0, 0);
      }
    }

    function applyIdle(t, intensity) {
      var amt = intensity !== undefined ? intensity : 1.0;
      var breath = Math.sin(t * 1.45) * 0.022 * amt;
      var sway = Math.sin(t * 0.72) * 0.028 * amt;
      chest.rotation.x = ((_basePoseRad.chest && _basePoseRad.chest[0]) || 0) + breath;
      chest.rotation.y = ((_basePoseRad.chest && _basePoseRad.chest[1]) || 0) + sway;
      head.rotation.y = ((_basePoseRad.head && _basePoseRad.head[1]) || 0) + Math.sin(t * 0.58 + 0.6) * 0.055 * amt;
      head.rotation.x = ((_basePoseRad.head && _basePoseRad.head[0]) || 0) + Math.cos(t * 1.1) * 0.022 * amt;
      return charApi;
    }

    function applyGesture(t, gestureKind, intensity) {
      var amt = intensity !== undefined ? intensity : 1.0;
      var g = String(gestureKind || 'explain').toLowerCase();
      if (g === 'explain') {
        var pulse = 0.5 + 0.5 * Math.sin(t * 2.6);
        armR.shoulder.rotation.x = ((_basePoseRad.shoulderR && _basePoseRad.shoulderR[0]) || -0.75) - pulse * 0.22 * amt;
        armR.elbow.rotation.x = ((_basePoseRad.elbowR && _basePoseRad.elbowR[0]) || -0.95) - (1 - pulse) * 0.24 * amt;
        armL.shoulder.rotation.x = ((_basePoseRad.shoulderL && _basePoseRad.shoulderL[0]) || -0.55) - (1 - pulse) * 0.16 * amt;
      } else if (g === 'point') {
        var lift = springStep(t, 0.25, { omega: 13, zeta: 0.42 }) * amt;
        armR.shoulder.rotation.x = -1.32 * lift;
        armR.shoulder.rotation.z = -0.18 * lift;
        armR.elbow.rotation.x = -0.15 * lift;
      } else if (g === 'nod') {
        head.rotation.x = ((_basePoseRad.head && _basePoseRad.head[0]) || 0) + Math.sin(t * 5.2) * 0.12 * amt;
      }
      return charApi;
    }

    function applyWalkCycle(t, cycleHz, strideAmp) {
      var hz = cycleHz !== undefined ? cycleHz : 1.05;
      var amp = strideAmp !== undefined ? strideAmp : 0.46;
      var ph = t * hz * Math.PI * 2;
      var sinP = Math.sin(ph);
      var cosP = Math.cos(ph);

      legL.hip.rotation.x = -sinP * amp;
      legR.hip.rotation.x = sinP * amp;
      legL.knee.rotation.x = Math.max(0, cosP) * amp * 1.15 + 0.06;
      legR.knee.rotation.x = Math.max(0, -cosP) * amp * 1.15 + 0.06;
      legL.ankle.rotation.x = sinP * 0.16;
      legR.ankle.rotation.x = -sinP * 0.16;

      armL.shoulder.rotation.x = sinP * amp * 0.62;
      armR.shoulder.rotation.x = -sinP * amp * 0.62;
      armL.elbow.rotation.x = -0.28 - Math.max(0, -sinP) * 0.24;
      armR.elbow.rotation.x = -0.28 - Math.max(0, sinP) * 0.24;

      pelvis.position.y = pelvisY - Math.abs(cosP) * 0.026;
      chest.rotation.y = -sinP * 0.08;
      return charApi;
    }

    /**
     * Analytical 2-Bone Law-of-Cosines Arm IK (`solveArmIK(side, targetWorldVec3, poleWorldVec3)`).
     * Deterministically aims `shoulder` and bends `elbow` so `wrist`/`hand` reaches `targetWorldVec3`.
     */
    function solveArmIK(side, targetWorldPos, poleWorldPos) {
      var isLeft = String(side || 'R').toUpperCase().indexOf('L') === 0;
      var arm = isLeft ? armL : armR;

      var targetW = Array.isArray(targetWorldPos)
        ? new THREE.Vector3(targetWorldPos[0], targetWorldPos[1], targetWorldPos[2])
        : targetWorldPos.clone();

      // Convert target & pole into chest local space (shoulder's parent)
      chest.updateWorldMatrix(true, false);
      var invChest = new THREE.Matrix4().copy(chest.matrixWorld).invert();
      var targetLocal = targetW.clone().applyMatrix4(invChest);
      var shoulderOrigin = arm.shoulder.position.clone();
      var toTarget = new THREE.Vector3().subVectors(targetLocal, shoulderOrigin);

      var L1 = upperArmLen;
      var L2 = forearmLen;
      var maxReach = (L1 + L2) * 0.995;
      var minReach = Math.abs(L1 - L2) + 0.02;
      var d = Math.max(minReach, Math.min(maxReach, toTarget.length()));
      if (toTarget.lengthSq() < 1e-8) return charApi;

      // Law of cosines for interior elbow bend & shoulder elevation offset
      var cosElbowInterior = Math.max(-1, Math.min(1, (L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2)));
      var elbowBend = -(Math.PI - Math.acos(cosElbowInterior)); // Flex forward (-X)

      var cosShoulderAngle = Math.max(-1, Math.min(1, (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d)));
      var alpha = Math.acos(cosShoulderAngle);

      // Rest arm hangs along -Y in chest space, and negative elbow.rotation.x flexes forearm toward +Z.
      // Exact closed-form orthonormal basis in the (dir, polePerp) plane so wrist hits targetLocal identically:
      var dir = toTarget.clone().normalize();
      var poleLocal;
      if (poleWorldPos) {
        var pw = Array.isArray(poleWorldPos)
          ? new THREE.Vector3(poleWorldPos[0], poleWorldPos[1], poleWorldPos[2])
          : poleWorldPos.clone();
        poleLocal = pw.applyMatrix4(invChest).sub(shoulderOrigin);
      } else {
        // Natural human elbow pole: behind (-Z) and slightly outward (±X; L is +X, R is -X)
        poleLocal = new THREE.Vector3((isLeft ? 1 : -1) * 0.35, -0.35, -0.85);
      }

      var polePerp = poleLocal.clone().addScaledVector(dir, -poleLocal.dot(dir));
      if (polePerp.lengthSq() < 1e-6) {
        polePerp.set(0, 0, -1).addScaledVector(dir, dir.z);
      }
      polePerp.normalize();

      // Upper arm (-yAxis) tilts from dir toward +polePerp by alpha; +zAxis points perpendicular in plane toward dir
      var upperDir = dir.clone().multiplyScalar(Math.cos(alpha)).addScaledVector(polePerp, Math.sin(alpha)).normalize();
      var yAxis = upperDir.clone().negate();
      var zAxis = dir.clone().multiplyScalar(Math.sin(alpha)).addScaledVector(polePerp, -Math.cos(alpha)).normalize();
      var xAxis = new THREE.Vector3().crossVectors(yAxis, zAxis).normalize();
      var rotMat = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);

      arm.shoulder.quaternion.setFromRotationMatrix(rotMat);
      arm.elbow.rotation.set(elbowBend, 0, 0);
      root.updateMatrixWorld(true);
      return charApi;
    }

    var charApi = {
      isCharacter3D: true,
      group: root,
      root: root,
      build: buildName,
      outfit: outfitName,
      parts: Object.assign({
        root: root,
        assembly: assembly,
        visor: visor,
        glasses: glasses,
        hardHat: hardHat
      }, joints),
      joints: joints,
      setPose: setPose,
      applyIdle: applyIdle,
      applyGesture: applyGesture,
      applyWalkCycle: applyWalkCycle,
      solveArmIK: solveArmIK,
      getBounds: function () {
        root.updateMatrixWorld(true);
        return new THREE.Box3().setFromObject(root);
      },
      update: function (t) {
        restoreBasePose();
        if (options.walkCycle) {
          applyWalkCycle(t, typeof options.walkCycle === 'number' ? options.walkCycle : 1.05);
        } else {
          if (options.autoIdle !== false) applyIdle(t, options.idleIntensity !== undefined ? options.idleIntensity : 1.0);
          if (options.gesture) applyGesture(t, options.gesture, options.gestureIntensity !== undefined ? options.gestureIntensity : 1.0);
        }
        if (options.ikTargetR) solveArmIK('R', typeof options.ikTargetR === 'function' ? options.ikTargetR(t) : options.ikTargetR, options.ikPoleR);
        if (options.ikTargetL) solveArmIK('L', typeof options.ikTargetL === 'function' ? options.ikTargetL(t) : options.ikTargetL, options.ikPoleL);
      }
    };

    return charApi;
  }

  // ==========================================================================
  // Register All Built-In Actors into `window.CineFrame`
  // ==========================================================================
  var _registeredOnTarget = new WeakSet();

  function registerAll(cf) {
    var target = cf || global.CineFrame;
    if (!target || typeof target.registerActor !== 'function') return;
    if (_registeredOnTarget.has(target)) return;
    _registeredOnTarget.add(target);

    var mappings = [
      [['abyssal-seabed', 'abyssalSeabed', 'abyssalSeabedSet', 'seabed', 'createAbyssalSeabedSet'], createAbyssalSeabedSet],
      [['subsea-fiber-cable', 'subseaFiberCable', 'subseaFiberCableRig', 'fiber-cable', 'cable', 'createSubseaFiberCableRig'], createSubseaFiberCableRig],
      [['deep-sea-shark', 'deepSeaShark', 'deepSeaSharkRig', 'shark', 'createDeepSeaSharkRig'], createDeepSeaSharkRig],
      [['deep-rov', 'deepRov', 'deepRovRig', 'rov', 'createDeepRovRig'], createDeepRovRig],
      [['stylized-human', 'stylizedHuman', 'stylizedHumanRig', 'human', 'createStylizedHumanRig'], createStylizedHumanRig],
      [['character3d', 'character3D', 'makeCharacter3D', 'modularCharacter', 'character'], makeCharacter3D],
      [['mechanicalCutawayRig', 'mechanical-cutaway', 'turbineCutawayRig', 'valveCutawayRig', 'mechanicalRig', 'createMechanicalCutawayRig'], createMechanicalCutawayRig],
      [['global-network-diorama', 'globalNetworkDiorama', 'globe', 'network-globe', 'createGlobalNetworkDiorama'], createGlobalNetworkDiorama]
    ];

    for (var i = 0; i < mappings.length; i++) {
      var aliases = mappings[i][0];
      var fn = mappings[i][1];
      for (var j = 0; j < aliases.length; j++) {
        target.registerActor(aliases[j], fn);
      }
    }

    target.makeCharacter3D = makeCharacter3D;
    target.createMechanicalRig = createMechanicalRig;
    target.springStep = springStep;
  }

  var CineFrameActors = {
    springStep: springStep,
    anchorBaseAtY0: anchorBaseAtY0,
    buildGearMesh: buildGearMesh,
    createMechanicalRig: createMechanicalRig,
    createMechanicalCutawayRig: createMechanicalCutawayRig,
    makeCharacter3D: makeCharacter3D,
    createAbyssalSeabedSet: createAbyssalSeabedSet,
    createSubseaFiberCableRig: createSubseaFiberCableRig,
    createDeepSeaSharkRig: createDeepSeaSharkRig,
    createDeepRovRig: createDeepRovRig,
    createStylizedHumanRig: createStylizedHumanRig,
    createGlobalNetworkDiorama: createGlobalNetworkDiorama,
    registerAll: registerAll
  };

  global.CineFrameActors = CineFrameActors;
  registerAll(global.CineFrame);
})(typeof window !== 'undefined' ? window : globalThis);
