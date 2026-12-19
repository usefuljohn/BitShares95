/*
 * Minimal QR Code SVG Generator (MIT License)
 *
 * Copyright (c) 2026 BTWTY Gateway Contributors
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 *
 * Implements ISO/IEC 18004 QR Code Model 2 (Versions 1-10, ECC Level M,
 * Alphanumeric & UTF-8 Byte modes, optimal mask selection 0-7, SVG output).
 */
(function (global) {
  'use strict';

  var MIN_VERSION = 1;
  var MAX_VERSION = 10;

  // ISO/IEC 18004 Table 9 - Error correction characteristics for Level M (versions 1..10)
  // Format bits for Level M = 0 (binary 00).
  var ECC_CODEWORDS_PER_BLOCK_M = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
  var NUM_ERROR_CORRECTION_BLOCKS_M = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];

  var ALPHANUMERIC_CHARSET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

  function utf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') {
      return Array.from(new TextEncoder().encode(str));
    }
    var utf8 = unescape(encodeURIComponent(str));
    var out = new Array(utf8.length);
    for (var i = 0; i < utf8.length; i++) {
      out[i] = utf8.charCodeAt(i);
    }
    return out;
  }

  function isAlphanumeric(str) {
    for (var i = 0; i < str.length; i++) {
      if (ALPHANUMERIC_CHARSET.indexOf(str.charAt(i)) === -1) {
        return false;
      }
    }
    return true;
  }

  function appendBits(val, len, bb) {
    for (var i = len - 1; i >= 0; i--) {
      bb.push((val >>> i) & 1);
    }
  }

  function getBit(x, i) {
    return ((x >>> i) & 1) !== 0;
  }

  function getNumRawDataModules(ver) {
    var result = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      var numAlign = Math.floor(ver / 7) + 2;
      result -= (25 * numAlign - 10) * numAlign - 55;
      if (ver >= 7) {
        result -= 36;
      }
    }
    return result;
  }

  function getNumDataCodewordsM(ver) {
    return (
      Math.floor(getNumRawDataModules(ver) / 8) -
      ECC_CODEWORDS_PER_BLOCK_M[ver] * NUM_ERROR_CORRECTION_BLOCKS_M[ver]
    );
  }

  function getAlignmentPatternPositions(ver) {
    if (ver === 1) return [];
    var numAlign = Math.floor(ver / 7) + 2;
    var step =
      ver === 32
        ? 26
        : Math.ceil((ver * 4 + 4) / (numAlign * 2 - 2)) * 2;
    var result = [6];
    for (var pos = ver * 4 + 10; result.length < numAlign; pos -= step) {
      result.splice(1, 0, pos);
    }
    return result;
  }

  // Reed-Solomon GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
  function reedSolomonMultiply(x, y) {
    var z = 0;
    for (var i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11d);
      z ^= ((y >>> i) & 1) * x;
    }
    return z;
  }

  function reedSolomonComputeDivisor(degree) {
    var result = new Array(degree).fill(0);
    result[degree - 1] = 1;
    var root = 1;
    for (var i = 0; i < degree; i++) {
      for (var j = 0; j < degree; j++) {
        result[j] = reedSolomonMultiply(result[j], root);
        if (j + 1 < degree) {
          result[j] ^= result[j + 1];
        }
      }
      root = reedSolomonMultiply(root, 0x02);
    }
    return result;
  }

  function reedSolomonComputeRemainder(data, divisor) {
    var result = new Array(divisor.length).fill(0);
    for (var i = 0; i < data.length; i++) {
      var factor = data[i] ^ result.shift();
      result.push(0);
      for (var j = 0; j < divisor.length; j++) {
        result[j] ^= reedSolomonMultiply(divisor[j], factor);
      }
    }
    return result;
  }

  function encodeSegment(text, version) {
    var bits = [];
    if (isAlphanumeric(text)) {
      // Mode 0010 (Alphanumeric), char count 9 bits for v1..9, 11 bits for v10
      var ccBitsAlpha = version <= 9 ? 9 : 11;
      appendBits(0x2, 4, bits);
      appendBits(text.length, ccBitsAlpha, bits);
      for (var i = 0; i + 1 < text.length; i += 2) {
        var c1 = ALPHANUMERIC_CHARSET.indexOf(text.charAt(i));
        var c2 = ALPHANUMERIC_CHARSET.indexOf(text.charAt(i + 1));
        appendBits(c1 * 45 + c2, 11, bits);
      }
      if (text.length % 2 === 1) {
        appendBits(ALPHANUMERIC_CHARSET.indexOf(text.charAt(text.length - 1)), 6, bits);
      }
    } else {
      // Mode 0100 (Byte), char count 8 bits for v1..9, 16 bits for v10
      var bytes = utf8Bytes(text);
      var ccBitsByte = version <= 9 ? 8 : 16;
      appendBits(0x4, 4, bits);
      appendBits(bytes.length, ccBitsByte, bits);
      for (var b = 0; b < bytes.length; b++) {
        appendBits(bytes[b], 8, bits);
      }
    }
    return bits;
  }

  function chooseVersionAndData(text) {
    for (var ver = MIN_VERSION; ver <= MAX_VERSION; ver++) {
      var dataCapBits = getNumDataCodewordsM(ver) * 8;
      var segBits = encodeSegment(text, ver);
      if (segBits.length <= dataCapBits) {
        var bb = segBits.slice();
        // Terminator (up to 4 zero bits)
        var termLen = Math.min(4, dataCapBits - bb.length);
        for (var t = 0; t < termLen; t++) bb.push(0);
        // Pad to byte boundary
        while (bb.length % 8 !== 0) bb.push(0);
        // Pad codewords 0xEC, 0x11 alternating
        for (var pad = 0; bb.length < dataCapBits; pad++) {
          appendBits(pad % 2 === 0 ? 0xec : 0x11, 8, bb);
        }
        var dataBytes = new Array(bb.length / 8);
        for (var i = 0; i < dataBytes.length; i++) {
          var byteVal = 0;
          for (var k = 0; k < 8; k++) {
            byteVal = (byteVal << 1) | bb[i * 8 + k];
          }
          dataBytes[i] = byteVal;
        }
        return { version: ver, dataCodewords: dataBytes };
      }
    }
    throw new RangeError('Input too long for QR Code versions 1-10 (ECC M)');
  }

  function addEccAndInterleave(data, version) {
    var numBlocks = NUM_ERROR_CORRECTION_BLOCKS_M[version];
    var blockEccLen = ECC_CODEWORDS_PER_BLOCK_M[version];
    var rawCodewords = Math.floor(getNumRawDataModules(version) / 8);
    var numShortBlocks = numBlocks - (rawCodewords % numBlocks);
    var shortBlockLen = Math.floor(rawCodewords / numBlocks);

    var blocks = [];
    var rsDiv = reedSolomonComputeDivisor(blockEccLen);
    var k = 0;
    for (var i = 0; i < numBlocks; i++) {
      var datLen = shortBlockLen - blockEccLen + (i < numShortBlocks ? 0 : 1);
      var dat = data.slice(k, k + datLen);
      k += datLen;
      var ecc = reedSolomonComputeRemainder(dat, rsDiv);
      if (i < numShortBlocks) {
        dat.push(0);
      }
      blocks.push(dat.concat(ecc));
    }

    var result = [];
    for (var col = 0; col < blocks[0].length; col++) {
      for (var b = 0; b < blocks.length; b++) {
        if (col !== shortBlockLen - blockEccLen || b >= numShortBlocks) {
          result.push(blocks[b][col]);
        }
      }
    }
    return result;
  }

  function buildMatrix(version) {
    var size = version * 4 + 17;
    var modules = [];
    var isFunction = [];
    for (var y = 0; y < size; y++) {
      modules.push(new Array(size).fill(false));
      isFunction.push(new Array(size).fill(false));
    }

    function setFunctionModule(x, y, isDark) {
      modules[y][x] = isDark;
      isFunction[y][x] = true;
    }

    function drawFinderPattern(x, y) {
      for (var dy = -4; dy <= 4; dy++) {
        for (var dx = -4; dx <= 4; dx++) {
          var dist = Math.max(Math.abs(dx), Math.abs(dy));
          var xx = x + dx;
          var yy = y + dy;
          if (0 <= xx && xx < size && 0 <= yy && yy < size) {
            setFunctionModule(xx, yy, dist !== 2 && dist !== 4);
          }
        }
      }
    }

    function drawAlignmentPattern(x, y) {
      for (var dy = -2; dy <= 2; dy++) {
        for (var dx = -2; dx <= 2; dx++) {
          setFunctionModule(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }

    function drawFormatBits(mask) {
      // ECC Level M = 0
      var data = (0 << 3) | mask;
      var rem = data;
      for (var i = 0; i < 10; i++) {
        rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      }
      var bits = ((data << 10) | rem) ^ 0x5412;

      for (var i1 = 0; i1 <= 5; i1++) setFunctionModule(8, i1, getBit(bits, i1));
      setFunctionModule(8, 7, getBit(bits, 6));
      setFunctionModule(8, 8, getBit(bits, 7));
      setFunctionModule(7, 8, getBit(bits, 8));
      for (var i2 = 9; i2 < 15; i2++) setFunctionModule(14 - i2, 8, getBit(bits, i2));

      for (var i3 = 0; i3 < 8; i3++) setFunctionModule(size - 1 - i3, 8, getBit(bits, i3));
      for (var i4 = 8; i4 < 15; i4++) setFunctionModule(8, size - 15 + i4, getBit(bits, i4));
      setFunctionModule(8, size - 8, true);
    }

    function drawVersion() {
      if (version < 7) return;
      var rem = version;
      for (var i = 0; i < 12; i++) {
        rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      }
      var bits = (version << 12) | rem;
      for (var j = 0; j < 18; j++) {
        var color = getBit(bits, j);
        var a = size - 11 + (j % 3);
        var b = Math.floor(j / 3);
        setFunctionModule(a, b, color);
        setFunctionModule(b, a, color);
      }
    }

    // Timing patterns
    for (var i = 0; i < size; i++) {
      setFunctionModule(6, i, i % 2 === 0);
      setFunctionModule(i, 6, i % 2 === 0);
    }

    // Finder patterns
    drawFinderPattern(3, 3);
    drawFinderPattern(size - 4, 3);
    drawFinderPattern(3, size - 4);

    // Alignment patterns
    var alignPatPos = getAlignmentPatternPositions(version);
    var numAlign = alignPatPos.length;
    for (var r = 0; r < numAlign; r++) {
      for (var c = 0; c < numAlign; c++) {
        if (!((r === 0 && c === 0) || (r === 0 && c === numAlign - 1) || (r === numAlign - 1 && c === 0))) {
          drawAlignmentPattern(alignPatPos[r], alignPatPos[c]);
        }
      }
    }

    // Format and version placeholders
    drawFormatBits(0);
    drawVersion();

    return {
      size: size,
      modules: modules,
      isFunction: isFunction,
      drawFormatBits: drawFormatBits
    };
  }

  function drawCodewords(mat, allCodewords) {
    var size = mat.size;
    var i = 0;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert++) {
        for (var j = 0; j < 2; j++) {
          var x = right - j;
          var upward = ((right + 1) & 2) === 0;
          var y = upward ? size - 1 - vert : vert;
          if (!mat.isFunction[y][x] && i < allCodewords.length * 8) {
            mat.modules[y][x] = getBit(allCodewords[i >>> 3], 7 - (i & 7));
            i++;
          }
        }
      }
    }
  }

  function applyMask(mat, mask) {
    var size = mat.size;
    for (var y = 0; y < size; y++) {
      for (var x = 0; x < size; x++) {
        if (mat.isFunction[y][x]) continue;
        var invert = false;
        switch (mask) {
          case 0: invert = (x + y) % 2 === 0; break;
          case 1: invert = y % 2 === 0; break;
          case 2: invert = x % 3 === 0; break;
          case 3: invert = (x + y) % 3 === 0; break;
          case 4: invert = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break;
          case 5: invert = ((x * y) % 2) + ((x * y) % 3) === 0; break;
          case 6: invert = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0; break;
          case 7: invert = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0; break;
        }
        if (invert) {
          mat.modules[y][x] = !mat.modules[y][x];
        }
      }
    }
  }

  function finderPenaltyCountPatterns(runHistory, size) {
    var n = runHistory[1];
    var core =
      n > 0 &&
      runHistory[2] === n &&
      runHistory[3] === n * 3 &&
      runHistory[4] === n &&
      runHistory[5] === n;
    return (
      (core && runHistory[0] >= n * 4 && runHistory[6] >= n ? 1 : 0) +
      (core && runHistory[6] >= n * 4 && runHistory[0] >= n ? 1 : 0)
    );
  }

  function finderPenaltyTerminateAndCount(currentRunColor, currentRunLength, runHistory, size) {
    if (currentRunColor) {
      finderPenaltyAddHistory(currentRunLength, runHistory, size);
      currentRunLength = 0;
    }
    currentRunLength += size;
    finderPenaltyAddHistory(currentRunLength, runHistory, size);
    return finderPenaltyCountPatterns(runHistory, size);
  }

  function finderPenaltyAddHistory(currentRunLength, runHistory, size) {
    if (runHistory[0] === 0) {
      currentRunLength += size;
    }
    runHistory.pop();
    runHistory.unshift(currentRunLength);
  }

  function getPenaltyScore(modules) {
    var size = modules.length;
    var result = 0;

    // N1 + N3 horizontal
    for (var y = 0; y < size; y++) {
      var runColor = false;
      var runX = 0;
      var runHistory = [0, 0, 0, 0, 0, 0, 0];
      for (var x = 0; x < size; x++) {
        if (modules[y][x] === runColor) {
          runX++;
          if (runX === 5) result += 3;
          else if (runX > 5) result++;
        } else {
          finderPenaltyAddHistory(runX, runHistory, size);
          if (!runColor) {
            result += finderPenaltyCountPatterns(runHistory, size) * 40;
          }
          runColor = modules[y][x];
          runX = 1;
        }
      }
      result += finderPenaltyTerminateAndCount(runColor, runX, runHistory, size) * 40;
    }

    // N1 + N3 vertical
    for (var x2 = 0; x2 < size; x2++) {
      var runColorV = false;
      var runY = 0;
      var runHistoryV = [0, 0, 0, 0, 0, 0, 0];
      for (var y2 = 0; y2 < size; y2++) {
        if (modules[y2][x2] === runColorV) {
          runY++;
          if (runY === 5) result += 3;
          else if (runY > 5) result++;
        } else {
          finderPenaltyAddHistory(runY, runHistoryV, size);
          if (!runColorV) {
            result += finderPenaltyCountPatterns(runHistoryV, size) * 40;
          }
          runColorV = modules[y2][x2];
          runY = 1;
        }
      }
      result += finderPenaltyTerminateAndCount(runColorV, runY, runHistoryV, size) * 40;
    }

    // N2: 2x2 blocks of same color
    for (var y3 = 0; y3 < size - 1; y3++) {
      for (var x3 = 0; x3 < size - 1; x3++) {
        var color = modules[y3][x3];
        if (
          color === modules[y3][x3 + 1] &&
          color === modules[y3 + 1][x3] &&
          color === modules[y3 + 1][x3 + 1]
        ) {
          result += 3;
        }
      }
    }

    // N4: balance of dark and light modules
    var dark = 0;
    for (var y4 = 0; y4 < size; y4++) {
      for (var x4 = 0; x4 < size; x4++) {
        if (modules[y4][x4]) dark++;
      }
    }
    var total = size * size;
    var k = Math.max(0, Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1);
    result += k * 10;
    return result;
  }

  function encode(text) {
    var chosen = chooseVersionAndData(String(text));
    var allCodewords = addEccAndInterleave(chosen.dataCodewords, chosen.version);
    var mat = buildMatrix(chosen.version);
    drawCodewords(mat, allCodewords);

    var bestMask = 0;
    var minPenalty = Infinity;
    for (var mask = 0; mask < 8; mask++) {
      applyMask(mat, mask);
      mat.drawFormatBits(mask);
      var penalty = getPenaltyScore(mat.modules);
      if (penalty < minPenalty) {
        bestMask = mask;
        minPenalty = penalty;
      }
      applyMask(mat, mask); // unapply
    }
    applyMask(mat, bestMask);
    mat.drawFormatBits(bestMask);

    return {
      version: chosen.version,
      size: mat.size,
      mask: bestMask,
      modules: mat.modules
    };
  }

  function buildPathData(qr, border) {
    var size = qr.size;
    var parts = [];
    for (var y = 0; y < size; y++) {
      for (var x = 0; x < size; x++) {
        if (qr.modules[y][x]) {
          parts.push('M' + (x + border) + ',' + (y + border) + 'h1v1h-1z');
        }
      }
    }
    return parts.join('');
  }

  function toSvgString(text, border) {
    if (typeof border !== 'number' || border < 0) border = 4;
    var qr = encode(text);
    var viewSize = qr.size + border * 2;
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
      viewSize +
      ' ' +
      viewSize +
      '" shape-rendering="crispEdges" role="img" aria-label="QR code">' +
      '<rect width="100%" height="100%" fill="#ffffff"/>' +
      '<path d="' +
      buildPathData(qr, border) +
      '" fill="#000000"/>' +
      '</svg>'
    );
  }

  function renderSvgElement(doc, text, border) {
    if (typeof border !== 'number' || border < 0) border = 4;
    var qr = encode(text);
    var viewSize = qr.size + border * 2;
    var ns = 'http://www.w3.org/2000/svg';
    var svg = doc.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + viewSize + ' ' + viewSize);
    svg.setAttribute('shape-rendering', 'crispEdges');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'QR code for ' + text);

    var bg = doc.createElementNS(ns, 'rect');
    bg.setAttribute('width', '100%');
    bg.setAttribute('height', '100%');
    bg.setAttribute('fill', '#ffffff');

    var path = doc.createElementNS(ns, 'path');
    path.setAttribute('d', buildPathData(qr, border));
    path.setAttribute('fill', '#000000');

    svg.appendChild(bg);
    svg.appendChild(path);
    return svg;
  }

  global.GatewayQR = {
    encode: encode,
    toSvgString: toSvgString,
    renderSvgElement: renderSvgElement
  };
})(typeof window !== 'undefined' ? window : globalThis);
