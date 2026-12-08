/*
 * QRtransfer codec — fountain-coded QR frame protocol.
 *
 * Everything here must be deterministic across JS engines: integer-only
 * PRNG (mulberry32 via Math.imul), a frozen degree table (no Math.log),
 * and explicit big-endian frame packing. The sender derives each frame's
 * block subset from (session, seq) alone; the receiver re-derives it, so
 * only the 4-byte seq travels in the frame.
 *
 * Frame layout (before Base45, big-endian):
 *   0  u8  magic 'Q' (0x51)
 *   1  u8  magic 'B' (0x42)
 *   2  u8  protocol version = 1
 *   3  u8  flags (bit0 = calibration frame)
 *   4  u16 session id
 *   6  u16 k (total block count)
 *   8  u16 blockLen (payload bytes per frame)
 *   10 u32 containerLen (bytes of real data before padding)
 *   14 u32 seq (frame number; doubles as PRNG seed)
 *   18 u32 crc32 over whole frame with this field zeroed
 *   22 ..  payload (blockLen bytes)
 *
 * Container = [u16 metaLen][meta JSON utf8][file bytes (maybe gzipped)]
 * meta = {n: name, t: mime, s: original size, h: sha256 hex, z: 1 if gzip}
 *
 * License: MIT
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.QRB = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var HEADER_LEN = 22;
  var MAGIC0 = 0x51, MAGIC1 = 0x42, PROTO_VER = 1;
  var FLAG_CALIBRATION = 1;

  // ---------------------------------------------------------------- Base45
  // RFC 9285. Output uses exactly the QR alphanumeric charset, so frames
  // can ride in alphanumeric mode: 2 chars per 11 bits instead of 8 bits
  // per byte-mode char (~3% real overhead vs 33% for base64).
  var B45_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
  var B45_REV = (function () {
    var m = {};
    for (var i = 0; i < B45_ALPHABET.length; i++) m[B45_ALPHABET[i]] = i;
    return m;
  })();

  function base45Encode(bytes) {
    var out = [];
    var i;
    for (i = 0; i + 1 < bytes.length; i += 2) {
      var n = bytes[i] * 256 + bytes[i + 1];
      out.push(
        B45_ALPHABET[n % 45],
        B45_ALPHABET[((n / 45) | 0) % 45],
        B45_ALPHABET[(n / 2025) | 0]
      );
    }
    if (i < bytes.length) {
      var b = bytes[i];
      out.push(B45_ALPHABET[b % 45], B45_ALPHABET[(b / 45) | 0]);
    }
    return out.join('');
  }

  function base45Decode(str) {
    var full = (str.length / 3) | 0;
    var rem = str.length % 3;
    if (rem === 1) return null; // invalid length
    var out = new Uint8Array(full * 2 + (rem === 2 ? 1 : 0));
    var o = 0;
    for (var i = 0; i + 2 < str.length || (i + 2 === str.length && rem === 0); i += 3) {
      var c0 = B45_REV[str[i]], c1 = B45_REV[str[i + 1]], c2 = B45_REV[str[i + 2]];
      if (c0 === undefined || c1 === undefined || c2 === undefined) return null;
      var n = c0 + c1 * 45 + c2 * 2025;
      if (n > 65535) return null;
      out[o++] = (n / 256) | 0;
      out[o++] = n % 256;
    }
    if (rem === 2) {
      var d0 = B45_REV[str[str.length - 2]], d1 = B45_REV[str[str.length - 1]];
      if (d0 === undefined || d1 === undefined) return null;
      var v = d0 + d1 * 45;
      if (v > 255) return null;
      out[o++] = v;
    }
    return out;
  }

  // ---------------------------------------------------------------- CRC32
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    var c = 0xffffffff;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  // ---------------------------------------------------------------- PRNG
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t;
      return (t ^ (t >>> 14)) >>> 0;
    };
  }

  function mixSeed(session, seq) {
    var h = Math.imul(session >>> 0, 0x9e3779b1) >>> 0;
    h = (h ^ seq) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
    return (h ^ (h >>> 16)) >>> 0;
  }

  // ------------------------------------------------- Degree distribution
  // Frozen robust-soliton-flavoured table, cumulative u32 thresholds.
  // Weights: d1 .05, d2 .50, d3 .17, d4 .08, d5 .05, d7 .05, d9 .04,
  // d19 .03, d59 .02, d179 .01. Integer thresholds -> zero float drift.
  var DEGREES =    [1,          2,          3,          4,          5,          7,          9,          19,         59,         179];
  var DEGREE_CUM = [214748364,  2362232012, 3092376453, 3435973836, 3650722201, 3865470566, 4037269258, 4166118277, 4252017623, 4294967295];

  function pickDegree(rng) {
    var r = rng();
    for (var i = 0; i < DEGREE_CUM.length; i++) {
      if (r <= DEGREE_CUM[i]) return DEGREES[i];
    }
    return DEGREES[DEGREES.length - 1];
  }

  // Which source blocks are XORed into frame `seq`? First k frames are
  // systematic (frame seq carries block seq verbatim); after that,
  // pseudo-random mixtures derived from (session, seq).
  function frameIndices(session, seq, k) {
    if (seq < k) return [seq];
    var rng = mulberry32(mixSeed(session, seq));
    var d = pickDegree(rng);
    if (d > k) d = k;
    if (d <= k / 2 || k <= 8) {
      var seen = {};
      var out = [];
      while (out.length < d) {
        var idx = rng() % k;
        if (!seen[idx]) {
          seen[idx] = true;
          out.push(idx);
        }
      }
      return out;
    }
    // Dense degree relative to k: partial Fisher-Yates (k is small here).
    var pool = new Array(k);
    for (var i = 0; i < k; i++) pool[i] = i;
    for (var j = 0; j < d; j++) {
      var swap = j + (rng() % (k - j));
      var tmp = pool[j];
      pool[j] = pool[swap];
      pool[swap] = tmp;
    }
    return pool.slice(0, d);
  }

  function xorInto(dst, src) {
    for (var i = 0; i < dst.length; i++) dst[i] ^= src[i];
  }

  // ---------------------------------------------------------------- Frames
  function packFrame(f) {
    var buf = new Uint8Array(HEADER_LEN + f.payload.length);
    var dv = new DataView(buf.buffer);
    buf[0] = MAGIC0;
    buf[1] = MAGIC1;
    buf[2] = PROTO_VER;
    buf[3] = f.flags || 0;
    dv.setUint16(4, f.session);
    dv.setUint16(6, f.k);
    dv.setUint16(8, f.payload.length);
    dv.setUint32(10, f.containerLen);
    dv.setUint32(14, f.seq);
    dv.setUint32(18, 0);
    buf.set(f.payload, HEADER_LEN);
    dv.setUint32(18, crc32(buf));
    return buf;
  }

  function unpackFrame(bytes) {
    if (!bytes || bytes.length < HEADER_LEN) return null;
    if (bytes[0] !== MAGIC0 || bytes[1] !== MAGIC1 || bytes[2] !== PROTO_VER) return null;
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var blockLen = dv.getUint16(8);
    if (bytes.length !== HEADER_LEN + blockLen) return null;
    var storedCrc = dv.getUint32(18);
    dv.setUint32(18, 0);
    var ok = crc32(bytes) === storedCrc;
    dv.setUint32(18, storedCrc);
    if (!ok) return null;
    return {
      flags: bytes[3],
      session: dv.getUint16(4),
      k: dv.getUint16(6),
      blockLen: blockLen,
      containerLen: dv.getUint32(10),
      seq: dv.getUint32(14),
      payload: bytes.subarray(HEADER_LEN)
    };
  }

  // ------------------------------------------------------------ Container
  function packContainer(meta, dataBytes) {
    var metaBytes = utf8Encode(JSON.stringify(meta));
    if (metaBytes.length > 65535) throw new Error('metadata too large');
    var out = new Uint8Array(2 + metaBytes.length + dataBytes.length);
    out[0] = metaBytes.length >> 8;
    out[1] = metaBytes.length & 0xff;
    out.set(metaBytes, 2);
    out.set(dataBytes, 2 + metaBytes.length);
    return out;
  }

  function parseContainer(bytes) {
    if (bytes.length < 2) return null;
    var metaLen = (bytes[0] << 8) | bytes[1];
    if (bytes.length < 2 + metaLen) return null;
    var meta;
    try {
      meta = JSON.parse(utf8Decode(bytes.subarray(2, 2 + metaLen)));
    } catch (e) {
      return null;
    }
    return { meta: meta, data: bytes.subarray(2 + metaLen) };
  }

  function utf8Encode(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.codePointAt(i);
      if (c > 0xffff) i++;
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return new Uint8Array(out);
  }

  function utf8Decode(bytes) {
    if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
    var s = '';
    for (var i = 0; i < bytes.length; ) {
      var b = bytes[i];
      if (b < 0x80) { s += String.fromCharCode(b); i += 1; }
      else if (b < 0xe0) { s += String.fromCharCode(((b & 31) << 6) | (bytes[i + 1] & 63)); i += 2; }
      else if (b < 0xf0) { s += String.fromCharCode(((b & 15) << 12) | ((bytes[i + 1] & 63) << 6) | (bytes[i + 2] & 63)); i += 3; }
      else {
        var cp = ((b & 7) << 18) | ((bytes[i + 1] & 63) << 12) | ((bytes[i + 2] & 63) << 6) | (bytes[i + 3] & 63);
        s += String.fromCodePoint(cp);
        i += 4;
      }
    }
    return s;
  }

  // -------------------------------------------------------------- Encoder
  function FountainEncoder(container, blockLen, session) {
    var k = Math.ceil(container.length / blockLen) || 1;
    if (k > 65535) throw new Error('file too large for blockLen (k > 65535)');
    var blocks = new Array(k);
    for (var i = 0; i < k; i++) {
      var block = new Uint8Array(blockLen);
      block.set(container.subarray(i * blockLen, Math.min((i + 1) * blockLen, container.length)));
      blocks[i] = block;
    }
    this.k = k;
    this.blockLen = blockLen;
    this.session = session >>> 0;
    this.containerLen = container.length;
    this._blocks = blocks;
  }

  FountainEncoder.prototype.frame = function (seq) {
    var indices = frameIndices(this.session, seq, this.k);
    var payload = new Uint8Array(this._blocks[indices[0]]);
    for (var i = 1; i < indices.length; i++) xorInto(payload, this._blocks[indices[i]]);
    return packFrame({
      session: this.session,
      k: this.k,
      containerLen: this.containerLen,
      seq: seq,
      flags: 0,
      payload: payload
    });
  };

  // -------------------------------------------------------------- Decoder
  // Peeling (belief propagation): each frame is an equation over unknown
  // blocks. Degree-1 equations solve a block; solved blocks are substituted
  // into pending equations, which may cascade.
  function FountainDecoder() {
    this.reset();
  }

  FountainDecoder.prototype.reset = function () {
    this.session = null;
    this.k = 0;
    this.blockLen = 0;
    this.containerLen = 0;
    this.blocks = null;
    this.solvedCount = 0;
    this.done = false;
    this.framesOk = 0;
    this.framesDup = 0;
    this.framesRedundant = 0;
    this.minSeq = Infinity;
    this.maxSeq = -1;
    this._seqSeen = new Set();
    this._eqs = new Set();
    this._byIndex = new Map();
  };

  FountainDecoder.prototype._init = function (f) {
    this.reset();
    this.session = f.session;
    this.k = f.k;
    this.blockLen = f.blockLen;
    this.containerLen = f.containerLen;
    this.blocks = new Array(f.k).fill(null);
  };

  // Accepts a parsed frame object (from unpackFrame). Returns a status
  // string: 'new-session' | 'progress' | 'duplicate' | 'redundant' |
  // 'done' | 'ignored'.
  FountainDecoder.prototype.addFrame = function (f) {
    if (!f || f.flags & FLAG_CALIBRATION) return 'ignored';
    var fresh = false;
    if (this.session === null || f.session !== this.session ||
        f.k !== this.k || f.blockLen !== this.blockLen) {
      this._init(f);
      fresh = true;
    }
    if (this.done) return 'done';
    if (this._seqSeen.has(f.seq)) {
      this.framesDup++;
      return 'duplicate';
    }
    this._seqSeen.add(f.seq);
    if (f.seq < this.minSeq) this.minSeq = f.seq;
    if (f.seq > this.maxSeq) this.maxSeq = f.seq;
    this.framesOk++;

    var indices = frameIndices(f.session, f.seq, f.k);
    var data = new Uint8Array(f.payload);
    var unknown = [];
    for (var i = 0; i < indices.length; i++) {
      var idx = indices[i];
      if (this.blocks[idx]) xorInto(data, this.blocks[idx]);
      else if (unknown.indexOf(idx) === -1) unknown.push(idx);
    }
    if (unknown.length === 0) {
      this.framesRedundant++;
      return fresh ? 'new-session' : 'redundant';
    }
    if (unknown.length === 1) {
      this._solve(unknown[0], data);
    } else {
      var eq = { idx: new Set(unknown), data: data };
      this._eqs.add(eq);
      for (var j = 0; j < unknown.length; j++) {
        var set = this._byIndex.get(unknown[j]);
        if (!set) this._byIndex.set(unknown[j], (set = new Set()));
        set.add(eq);
      }
    }
    if (this.solvedCount === this.k) {
      this.done = true;
      return 'done';
    }
    return fresh ? 'new-session' : 'progress';
  };

  FountainDecoder.prototype._solve = function (index, data) {
    var queue = [[index, data]];
    while (queue.length) {
      var item = queue.pop();
      var idx = item[0];
      if (this.blocks[idx]) continue;
      this.blocks[idx] = item[1];
      this.solvedCount++;
      var eqs = this._byIndex.get(idx);
      if (!eqs) continue;
      this._byIndex.delete(idx);
      var iter = Array.from(eqs);
      for (var i = 0; i < iter.length; i++) {
        var eq = iter[i];
        if (!this._eqs.has(eq)) continue;
        eq.idx.delete(idx);
        xorInto(eq.data, item[1]);
        if (eq.idx.size === 1) {
          var last = eq.idx.values().next().value;
          this._eqs.delete(eq);
          var lastSet = this._byIndex.get(last);
          if (lastSet) lastSet.delete(eq);
          queue.push([last, eq.data]);
        }
      }
    }
  };

  FountainDecoder.prototype.getContainer = function () {
    if (!this.done) return null;
    var out = new Uint8Array(this.containerLen);
    for (var i = 0; i < this.k; i++) {
      var start = i * this.blockLen;
      if (start >= this.containerLen) break;
      out.set(this.blocks[i].subarray(0, Math.min(this.blockLen, this.containerLen - start)), start);
    }
    return out;
  };

  // Fraction of displayed frames actually captured (seq gaps = misses).
  FountainDecoder.prototype.captureRate = function () {
    if (this.maxSeq < 0) return 0;
    var shown = this.maxSeq - this.minSeq + 1;
    return (this.framesOk + this.framesDup) / shown;
  };

  return {
    HEADER_LEN: HEADER_LEN,
    FLAG_CALIBRATION: FLAG_CALIBRATION,
    base45Encode: base45Encode,
    base45Decode: base45Decode,
    crc32: crc32,
    mulberry32: mulberry32,
    mixSeed: mixSeed,
    pickDegree: pickDegree,
    frameIndices: frameIndices,
    xorInto: xorInto,
    packFrame: packFrame,
    unpackFrame: unpackFrame,
    packContainer: packContainer,
    parseContainer: parseContainer,
    FountainEncoder: FountainEncoder,
    FountainDecoder: FountainDecoder
  };
});

// ClipVault: expose the UMD result as an ES module export.
export default self.QRB;
