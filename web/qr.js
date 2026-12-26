// Pure-JS Standard QR Code (Version 3-L, 29x29, up to 53 bytes) SVG Generator
(function (global) {
  const SIZE = 29;
  const DATA_CODEWORDS = 55;
  const EC_CODEWORDS = 15;
  // Precomputed 15-bit format string for Error Correction L (01) + Mask 0 (000)
  const FORMAT_BITS_L0 = 0b111011111000100;

  // GF(256) tables with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsComputeEC(data, ecLen) {
    const gen = rsGeneratorPoly(ecLen);
    const msg = new Uint8Array(data.length + ecLen);
    msg.set(data);
    for (let i = 0; i < data.length; i++) {
      const coef = msg[i];
      if (coef !== 0) {
        for (let j = 0; j < gen.length; j++) {
          msg[i + j] ^= gfMul(gen[j], coef);
        }
      }
    }
    return msg.slice(data.length);
  }

  function encodeData(text) {
    const bytes = new TextEncoder().encode(text.slice(0, 53));
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };
    pushBits(0b0100, 4); // Byte mode
    pushBits(bytes.length, 8);
    for (const b of bytes) pushBits(b, 8);
    // Terminator (up to 4 zero bits)
    const maxBits = DATA_CODEWORDS * 8;
    for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);
    const data = new Uint8Array(DATA_CODEWORDS);
    for (let i = 0; i < bits.length / 8; i++) {
      let v = 0;
      for (let b = 0; b < 8; b++) v = (v << 1) | bits[i * 8 + b];
      data[i] = v;
    }
    const padBytes = [0xec, 0x11];
    let p = 0;
    for (let i = bits.length / 8; i < DATA_CODEWORDS; i++) {
      data[i] = padBytes[p++ % 2];
    }
    const ec = rsComputeEC(data, EC_CODEWORDS);
    const full = new Uint8Array(DATA_CODEWORDS + EC_CODEWORDS);
    full.set(data);
    full.set(ec, DATA_CODEWORDS);
    return full;
  }

  function buildMatrix(text) {
    const mod = Array.from({ length: SIZE }, () => new Int8Array(SIZE).fill(-1));
    const isFunc = Array.from({ length: SIZE }, () => new Uint8Array(SIZE));

    const setFunc = (r, c, val) => {
      if (r >= 0 && r < SIZE && c >= 0 && c < SIZE) {
        mod[r][c] = val ? 1 : 0;
        isFunc[r][c] = 1;
      }
    };

    // Finder patterns + separators
    const drawFinder = (tr, tc) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = tr + dr, c = tc + dc;
          if (r < 0 || r >= SIZE || c < 0 || c >= SIZE) continue;
          const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
          const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
          setFunc(r, c, inOuter && (onBorder || inCenter));
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, SIZE - 7);
    drawFinder(SIZE - 7, 0);

    // Alignment pattern at (22, 22) for Version 3
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
        setFunc(22 + dr, 22 + dc, dark);
      }
    }

    // Timing patterns
    for (let i = 8; i < SIZE - 8; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }

    // Dark module & reserve format info areas
    setFunc(SIZE - 8, 8, 1);
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) {
        isFunc[8][i] = 1;
        isFunc[i][8] = 1;
      }
    }
    for (let i = SIZE - 8; i < SIZE; i++) {
      isFunc[8][i] = 1;
      isFunc[i][8] = 1;
    }

    // Write codewords in zigzag + Mask 0: (r + c) % 2 === 0
    const codewords = encodeData(text);
    const bitStream = [];
    for (const cw of codewords) {
      for (let b = 7; b >= 0; b--) bitStream.push((cw >> b) & 1);
    }
    let bitIdx = 0;
    let upward = true;
    for (let col = SIZE - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (let i = 0; i < SIZE; i++) {
        const r = upward ? SIZE - 1 - i : i;
        for (let dc = 0; dc < 2; dc++) {
          const c = col - dc;
          if (!isFunc[r][c]) {
            const bit = bitIdx < bitStream.length ? bitStream[bitIdx++] : 0;
            const masked = ((r + c) % 2 === 0) ? (bit ^ 1) : bit;
            mod[r][c] = masked;
          }
        }
      }
      upward = !upward;
    }

    // Write format info (L + Mask 0)
    const fb = (idx) => (FORMAT_BITS_L0 >> idx) & 1;
    const coords1 = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
    ];
    const coords2 = [
      [SIZE - 1, 8], [SIZE - 2, 8], [SIZE - 3, 8], [SIZE - 4, 8],
      [SIZE - 5, 8], [SIZE - 6, 8], [SIZE - 7, 8],
      [8, SIZE - 8], [8, SIZE - 7], [8, SIZE - 6], [8, SIZE - 5],
      [8, SIZE - 4], [8, SIZE - 3], [8, SIZE - 2], [8, SIZE - 1],
    ];
    for (let i = 0; i < 15; i++) {
      const bit = fb(14 - i);
      mod[coords1[i][0]][coords1[i][1]] = bit;
      mod[coords2[i][0]][coords2[i][1]] = bit;
    }
    return mod;
  }

  function renderQRCodeSVG(text, pxSize) {
    const size = pxSize || 184;
    const quiet = 3;
    const total = SIZE + quiet * 2;
    const mat = buildMatrix(text);
    let paths = "";
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        if (mat[r][c] === 1) {
          paths += `M${c + quiet},${r + quiet}h1v1h-1z`;
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${size}" height="${size}" shape-rendering="crispEdges" role="img" aria-label="QChain Wallet QR Code"><rect width="${total}" height="${total}" fill="#ffffff" rx="2"/><path d="${paths}" fill="#0a0e1a"/></svg>`;
  }

  global.QChainQR = { renderSVG: renderQRCodeSVG };
})(window);
