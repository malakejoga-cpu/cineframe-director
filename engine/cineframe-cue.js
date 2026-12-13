/* ==========================================================================
   CineFrame Director — Phrase-Anchored Audio Cue Helper (`cineframe-cue.js`)
   Maps spoken phrases in `audio/manifest.json` to exact seconds & frame indices
   via `cue(phrase, offsetSec)` and `cueRange(startPhrase, endPhrase, opts)`.
   ========================================================================== */
(function (global) {
  'use strict';

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function round3(v) {
    return Math.round(v * 1000) / 1000;
  }

  // Normalize spoken tokens: lowercase, strip surrounding punctuation, split hyphens into atomic tokens
  function tokenizePhrase(text) {
    if (text === null || text === undefined) return [];
    var cleaned = String(text)
      .toLowerCase()
      .replace(/[\u2018\u2019']/g, "'")
      .replace(/[\u2013\u2014-]/g, ' ')
      .replace(/[^a-z0-9'\s%]/g, ' ')
      .trim();
    if (!cleaned) return [];
    return cleaned.split(/\s+/).filter(Boolean);
  }

  function flattenManifestWords(manifest) {
    var rawWords = (manifest && Array.isArray(manifest.words)) ? manifest.words : [];
    var flat = [];

    for (var i = 0; i < rawWords.length; i++) {
      var w = rawWords[i];
      if (!w) continue;
      var rawText = String(w.word !== undefined ? w.word : (w.text || '')).trim();
      if (!rawText) continue;
      var wStart = typeof w.start === 'number' ? w.start : 0;
      var wEnd = typeof w.end === 'number' ? w.end : (wStart + 0.22);
      var subTokens = tokenizePhrase(rawText);

      if (subTokens.length <= 1) {
        flat.push({
          token: subTokens[0] || rawText.toLowerCase(),
          raw: rawText,
          start: wStart,
          end: Math.max(wStart + 0.02, wEnd),
          wordIndex: i,
          segmentId: w.segmentId || null
        });
      } else {
        // Split hyphenated manifest token (e.g. "iron-fifty-six") proportionally across sub-tokens
        var span = Math.max(0.04, wEnd - wStart);
        var step = span / subTokens.length;
        for (var s = 0; s < subTokens.length; s++) {
          flat.push({
            token: subTokens[s],
            raw: rawText,
            start: wStart + s * step,
            end: wStart + (s + 1) * step,
            wordIndex: i,
            segmentId: w.segmentId || null
          });
        }
      }
    }
    return flat;
  }

  function createCueHelper(manifest, options) {
    options = options || {};
    var fps = Math.max(1, Number(options.fps || (manifest && manifest.fps) || 30));
    var duration = Number(
      options.duration ||
      (manifest && (manifest.totalDuration || manifest.duration)) ||
      30
    );
    var globalOffset = Number((manifest && manifest.globalOffset) || options.globalOffset || 0);
    var strict = Boolean(options.strict);

    var flatTokens = flattenManifestWords(manifest);
    var segments = (manifest && Array.isArray(manifest.segments)) ? manifest.segments : [];

    function findPhraseMatch(phrase, minFlatIndex) {
      var startFrom = Math.max(0, minFlatIndex || 0);
      if (typeof phrase === 'number' && isFinite(phrase)) {
        var directT = clamp(phrase, 0, duration);
        return { start: directT, end: directT, matchedText: String(phrase), nextIndex: startFrom };
      }

      var rawQuery = String(phrase || '').trim();
      if (!rawQuery || rawQuery === '@start') {
        return { start: 0, end: 0, matchedText: '@start', nextIndex: 0 };
      }
      if (rawQuery === '@end') {
        return { start: duration, end: duration, matchedText: '@end', nextIndex: flatTokens.length };
      }

      // Check segment ID match first (e.g., cue('shot-02-iron'))
      for (var si = 0; si < segments.length; si++) {
        if (segments[si] && segments[si].id === rawQuery) {
          var segStart = Math.max(0, Number(segments[si].start || 0) - (segments.length > 1 ? 0 : globalOffset));
          var segEnd = Math.max(segStart, Number(segments[si].end || duration) - (segments.length > 1 ? 0 : globalOffset));
          return {
            start: clamp(segStart, 0, duration),
            end: clamp(segEnd, 0, duration),
            matchedText: segments[si].id,
            nextIndex: startFrom
          };
        }
      }

      var qTokens = tokenizePhrase(rawQuery);
      if (qTokens.length === 0 || flatTokens.length === 0) {
        if (strict) {
          throw new Error('[CineFrameCue] Cannot resolve phrase "' + rawQuery + '" (empty query or manifest words).');
        }
        return { start: 0, end: Math.min(0.5, duration), matchedText: rawQuery, unresolved: true, nextIndex: startFrom };
      }

      // 1. Exact consecutive multi-token match starting from `startFrom`
      for (var pass = 0; pass < 2; pass++) {
        var beginIdx = pass === 0 ? startFrom : 0;
        for (var i = beginIdx; i <= flatTokens.length - qTokens.length; i++) {
          var allExact = true;
          for (var k = 0; k < qTokens.length; k++) {
            if (flatTokens[i + k].token !== qTokens[k]) {
              allExact = false;
              break;
            }
          }
          if (allExact) {
            return {
              start: clamp(flatTokens[i].start, 0, duration),
              end: clamp(flatTokens[i + qTokens.length - 1].end, 0, duration),
              matchedText: flatTokens.slice(i, i + qTokens.length).map(function (t) { return t.token; }).join(' '),
              nextIndex: i + qTokens.length
            };
          }
        }
      }

      // 2. Prefix / stem fallback (e.g. "tricking" matching "tricking" or "electromagnetic" prefix)
      for (var j = startFrom; j <= flatTokens.length - qTokens.length; j++) {
        var prefixOk = true;
        for (var p = 0; p < qTokens.length; p++) {
          var ft = flatTokens[j + p].token;
          var qt = qTokens[p];
          if (ft.indexOf(qt) !== 0 && qt.indexOf(ft) !== 0) {
            prefixOk = false;
            break;
          }
        }
        if (prefixOk) {
          return {
            start: clamp(flatTokens[j].start, 0, duration),
            end: clamp(flatTokens[j + qTokens.length - 1].end, 0, duration),
            matchedText: flatTokens.slice(j, j + qTokens.length).map(function (t) { return t.token; }).join(' '),
            nextIndex: j + qTokens.length
          };
        }
      }

      if (strict) {
        throw new Error('[CineFrameCue] Spoken phrase not found in manifest.json: "' + rawQuery + '"');
      }
      console.warn('[CineFrameCue] Phrase not found in manifest, defaulting to 0s:', rawQuery);
      return { start: 0, end: Math.min(0.5, duration), matchedText: rawQuery, unresolved: true, nextIndex: startFrom };
    }

    function resolveDetail(phrase, offsetSec, useEnd) {
      var off = typeof offsetSec === 'number' && isFinite(offsetSec) ? offsetSec : 0;
      var match = findPhraseMatch(phrase, 0);
      var baseSec = useEnd ? match.end : match.start;
      var sec = round3(clamp(baseSec + off, 0, duration));
      return {
        phrase: String(phrase || ''),
        matchedText: match.matchedText,
        unresolved: Boolean(match.unresolved),
        seconds: sec,
        frame: Math.round(sec * fps),
        start: round3(match.start),
        end: round3(match.end),
        startFrame: Math.round(match.start * fps),
        endFrame: Math.round(match.end * fps),
        fps: fps
      };
    }

    // Primary `cue(phrase, offsetSec)` -> returns exact seconds (Number)
    function cue(phrase, offsetSec) {
      return resolveDetail(phrase, offsetSec, false).seconds;
    }

    cue.end = function (phrase, offsetSec) {
      return resolveDetail(phrase, offsetSec, true).seconds;
    };

    cue.frame = function (phrase, offsetSec) {
      return resolveDetail(phrase, offsetSec, false).frame;
    };

    cue.detail = function (phrase, offsetSec) {
      return resolveDetail(phrase, offsetSec, false);
    };

    // `cueRange(startPhrase, endPhrase, rangeOpts)` -> returns exact seconds + frames window
    function cueRange(startPhrase, endPhrase, rangeOpts) {
      rangeOpts = rangeOpts || {};
      var startOff = typeof rangeOpts === 'number'
        ? rangeOpts
        : Number(rangeOpts.startOffset || rangeOpts.padStart || 0);
      var endOff = Number((typeof rangeOpts === 'object' && (rangeOpts.endOffset || rangeOpts.padEnd)) || 0);

      var mStart = findPhraseMatch(startPhrase, 0);
      var searchAfter = Math.max(0, (mStart.nextIndex || 1) - 1);
      var mEnd = (endPhrase !== undefined && endPhrase !== null)
        ? findPhraseMatch(endPhrase, searchAfter)
        : mStart;

      var s = round3(clamp(mStart.start + startOff, 0, duration));
      var e = round3(clamp(Math.max(s + (1 / fps), mEnd.end + endOff), 0, duration));

      return {
        start: s,
        end: e,
        duration: round3(e - s),
        startFrame: Math.round(s * fps),
        endFrame: Math.round(e * fps),
        frameCount: Math.max(1, Math.round((e - s) * fps)),
        fps: fps,
        startMatched: mStart.matchedText,
        endMatched: mEnd.matchedText
      };
    }

    return {
      fps: fps,
      duration: duration,
      cue: cue,
      cueEnd: cue.end,
      cueFrame: cue.frame,
      cueDetail: cue.detail,
      cueRange: cueRange
    };
  }

  async function loadFromUrl(manifestUrl, options) {
    var url = manifestUrl || './audio/manifest.json';
    var res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) {
      throw new Error('[CineFrameCue] Failed to load manifest from ' + url + ' (HTTP ' + res.status + ')');
    }
    var manifest = await res.json();
    return createCueHelper(manifest, options);
  }

  function attachToStage(stage, manifest, options) {
    if (!stage) return null;
    var helper = createCueHelper(manifest || stage.manifest, Object.assign({
      duration: stage.duration,
      fps: (stage.bible && stage.bible.resolution && stage.bible.resolution.fps) || 30
    }, options || {}));

    stage.cue = helper.cue;
    stage.cueEnd = helper.cueEnd;
    stage.cueFrame = helper.cueFrame;
    stage.cueDetail = helper.cueDetail;
    stage.cueRange = helper.cueRange;
    stage.cues = helper;
    return helper;
  }

  var CineFrameCue = {
    create: createCueHelper,
    fromManifest: createCueHelper,
    load: loadFromUrl,
    attachToStage: attachToStage,
    tokenize: tokenizePhrase
  };

  global.CineFrameCue = CineFrameCue;
})(typeof window !== 'undefined' ? window : globalThis);
