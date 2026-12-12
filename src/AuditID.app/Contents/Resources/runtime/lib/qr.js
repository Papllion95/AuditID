/**
 * 二维码编码器（纯 JS，零依赖）。
 *
 * 为什么自己写：runtime 里没有 node_modules，也装不了依赖（App 是拖进
 * /Applications 就能跑的 .app），而后端又必须自己生成二维码 —— 登录接口
 * 不返回 CORS 头，建 key / 轮询只能走本地服务。
 *
 * 只做扫码登录需要的那一小块：
 *   · byte 模式（URL 全是 ASCII，用不上数字/汉字分段）
 *   · 纠错等级 M（容错 15%，屏幕上扫足够）
 *   · 版本 1–10（最长 213 字节，一条登录 URL 最多 80）
 * 不做：多分段优化、Kanji、结构化追加。
 *
 * 输出的是模块矩阵（rows[y][x] === '1' 表示深色），渲染交给前端做 SVG ——
 * 后端不碰像素，也就不用写 PNG 编码器。
 */

// 纠错等级 M 的两张表（ISO/IEC 18004 表 9）。下标就是版本号，0 位空着。
// 每个块的纠错码字数 / 块数，其余（数据码字、每块数据长度）都能从模块数推出来。
const ECC_PER_BLOCK = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const NUM_BLOCKS = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const MAX_VERSION = 10;

/** 某个版本里「能放数据 + 纠错」的模块总数（不含功能图形）。 */
function rawDataModules(ver) {
  let result = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    const numAlign = Math.floor(ver / 7) + 2;
    result -= (25 * numAlign - 10) * numAlign - 55;
    if (ver >= 7) result -= 36;   // 版本信息区
  }
  return result;
}

/** 某个版本的数据码字数（扣掉纠错码字）。 */
function dataCodewords(ver) {
  return Math.floor(rawDataModules(ver) / 8) - ECC_PER_BLOCK[ver] * NUM_BLOCKS[ver];
}

/** 校正图形中心坐标；版本 1 没有。 */
function alignPositions(ver) {
  if (ver === 1) return [];
  const numAlign = Math.floor(ver / 7) + 2;
  const step = Math.ceil((ver * 4 + 4) / (numAlign * 2 - 2)) * 2;
  const result = [6];
  for (let pos = ver * 4 + 10; result.length < numAlign; pos -= step) result.splice(1, 0, pos);
  return result;
}

/* ---------------------------------------------------------------- GF(256) */

/** GF(256) 乘法，本原多项式 0x11D。 */
function gfMul(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i -= 1) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}

/** 生成多项式 ∏(x - α^i)，i = 0..degree-1，返回低位在前的系数。 */
function rsDivisor(degree) {
  const result = new Array(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i += 1) {
    for (let j = 0; j < degree; j += 1) {
      result[j] = gfMul(result[j], root);
      if (j + 1 < degree) result[j] ^= result[j + 1];
    }
    root = gfMul(root, 0x02);
  }
  return result;
}

/** 余式 = data · x^degree mod divisor，也就是要附在数据后面的纠错码字。 */
function rsRemainder(data, divisor) {
  const result = divisor.map(() => 0);
  for (const byte of data) {
    const factor = byte ^ result.shift();
    result.push(0);
    for (let i = 0; i < divisor.length; i += 1) result[i] ^= gfMul(divisor[i], factor);
  }
  return result;
}

/* ------------------------------------------------------------- 码字组装 */

function bytesOf(text) {
  if (typeof Buffer !== 'undefined') return Array.from(Buffer.from(text, 'utf8'));
  return Array.from(new TextEncoder().encode(text));
}

/** 这个版本能装多少字节（byte 模式，扣掉 4 位模式指示 + 字符计数）。 */
function capacityBytes(ver) {
  return Math.floor((dataCodewords(ver) * 8 - 4 - (ver < 10 ? 8 : 16)) / 8);
}

/** 数据码字：模式指示 + 计数 + 内容 + 终止符 + 补齐 + 填充字节。 */
function dataBits(bytes, ver) {
  const bits = [];
  const push = (value, len) => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);                        // byte 模式
  push(bytes.length, ver < 10 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);
  const total = dataCodewords(ver) * 8;
  push(0, Math.min(4, total - bits.length));      // 终止符最多 4 位
  push(0, (8 - (bits.length % 8)) % 8);           // 补到整字节
  for (let pad = 0xec; bits.length < total; pad ^= 0xec ^ 0x11) push(pad, 8);
  const out = [];
  for (let i = 0; i < bits.length; i += 8) {
    let value = 0;
    for (let j = 0; j < 8; j += 1) value = (value << 1) | bits[i + j];
    out.push(value);
  }
  return out;
}

/** 分块算纠错，再按标准交错排列。 */
function withEcc(data, ver) {
  const numBlocks = NUM_BLOCKS[ver];
  const eccLen = ECC_PER_BLOCK[ver];
  const rawCodewords = Math.floor(rawDataModules(ver) / 8);
  const numShort = numBlocks - (rawCodewords % numBlocks);
  const shortLen = Math.floor(rawCodewords / numBlocks);
  const divisor = rsDivisor(eccLen);
  const blocks = [];
  for (let i = 0, k = 0; i < numBlocks; i += 1) {
    const take = shortLen - eccLen + (i < numShort ? 0 : 1);
    const dat = data.slice(k, k + take);
    k += take;
    const ecc = rsRemainder(dat, divisor);
    // 短块先补一个 0 占位，交错时靠下标跳过，长度就对齐了
    if (i < numShort) dat.push(0);
    blocks.push(dat.concat(ecc));
  }
  const result = [];
  for (let i = 0; i < blocks[0].length; i += 1) {
    for (let j = 0; j < blocks.length; j += 1) {
      if (i !== shortLen - eccLen || j >= numShort) result.push(blocks[j][i]);
    }
  }
  return result;
}

/* --------------------------------------------------------------- 绘制 */

function bitAt(value, index) {
  return (value >>> index) & 1;
}

/** 格式信息：5 位（纠错等级 + 掩码）加 BCH(15,5)，再异或 0x5412。 */
function formatBits(mask) {
  const data = (0b00 << 3) | mask;        // 纠错等级 M 的编码是 00
  let rem = data;
  for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

/** 版本信息（版本 ≥ 7 才有）：6 位版本号加 BCH(18,6)。 */
function versionBits(ver) {
  let rem = ver;
  for (let i = 0; i < 12; i += 1) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (ver << 12) | rem;
}

function maskHit(mask, x, y) {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

/** 画功能图形，返回 { modules, isFunc }。 */
function drawFunctionPatterns(ver) {
  const size = ver * 4 + 17;
  const modules = Array.from({ length: size }, () => new Array(size).fill(0));
  const isFunc = Array.from({ length: size }, () => new Array(size).fill(false));
  const put = (x, y, dark) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    modules[y][x] = dark ? 1 : 0;
    isFunc[y][x] = true;
  };

  // 三个定位图形（含 1 格分隔带）：距离中心 2 和 4 的位置是浅色
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        put(cx + dx, cy + dy, dist !== 2 && dist !== 4);
      }
    }
  }

  // 定位图形之间的时序线：只画 8 .. size-9 这一段，两头本来就是定位图形和
  // 分隔带，别去碰（x=6 这一列会穿过定位图形，整列刷会把它切成 6 格宽）。
  // 奇偶从定位图形那一格（坐标 6）算起，所以偶数坐标是深色。
  for (let i = 8; i < size - 8; i += 1) {
    put(6, i, i % 2 === 0);
    put(i, 6, i % 2 === 0);
  }

  // 校正图形：三个角上与定位图形重叠的跳过
  const pos = alignPositions(ver);
  const n = pos.length;
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < n; j += 1) {
      if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) continue;
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          put(pos[j] + dx, pos[i] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }
  }

  // 先占住格式信息的位置（真正的值要等掩码定了再写）。两份副本都要占：
  // 左上角那一圈，加上左下角 7 格、右上角 8 格，还有固定的深色模块 ——
  // 少占一格，数据位就会往那儿塞，后面的码字整体错位。
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      put(8, i, false);
      put(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i += 1) put(size - 1 - i, 8, false);
  for (let i = 0; i < 7; i += 1) put(8, size - 1 - i, false);
  put(8, size - 8, true);

  // 版本信息
  if (ver >= 7) {
    for (let i = 0; i < 18; i += 1) {
      const bit = bitAt(versionBits(ver), i);
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      put(a, b, bit === 1);
      put(b, a, bit === 1);
    }
  }
  return { modules, isFunc, size };
}

function placeData(modules, isFunc, size, codewords) {
  let index = 0;
  const total = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;         // 时序线那一列整列跳过
    for (let vert = 0; vert < size; vert += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (isFunc[y][x]) continue;
        if (index < total) {
          modules[y][x] = bitAt(codewords[index >>> 3], 7 - (index & 7));
          index += 1;
        } else {
          modules[y][x] = 0;            // 剩余位（remainder bits）留浅色
        }
      }
    }
  }
}

function applyFormat(modules, isFunc, size, mask) {
  const bits = formatBits(mask);
  // 格式信息也要进「功能模块」表，否则掩码会把它们再翻一次，扫出来是乱码。
  const put = (x, y, value) => { modules[y][x] = value; isFunc[y][x] = true; };
  for (let i = 0; i <= 5; i += 1) put(8, i, bitAt(bits, i));
  put(8, 7, bitAt(bits, 6));
  put(8, 8, bitAt(bits, 7));
  put(7, 8, bitAt(bits, 8));
  for (let i = 9; i < 15; i += 1) put(14 - i, 8, bitAt(bits, i));
  for (let i = 0; i < 8; i += 1) put(size - 1 - i, 8, bitAt(bits, i));
  for (let i = 8; i < 15; i += 1) put(8, size - 15 + i, bitAt(bits, i));
  put(8, size - 8, 1);                  // 固定的深色模块
}

/** 掩码罚分：连续同色、2×2 同色块、类定位图形、深浅失衡。 */
function penalty(modules, size) {
  let score = 0;
  const runScore = (len) => (len >= 5 ? 3 + (len - 5) : 0);
  for (let y = 0; y < size; y += 1) {
    let run = 1;
    for (let x = 1; x < size; x += 1) {
      if (modules[y][x] === modules[y][x - 1]) { run += 1; } else { score += runScore(run); run = 1; }
    }
    score += runScore(run);
  }
  for (let x = 0; x < size; x += 1) {
    let run = 1;
    for (let y = 1; y < size; y += 1) {
      if (modules[y][x] === modules[y - 1][x]) { run += 1; } else { score += runScore(run); run = 1; }
    }
    score += runScore(run);
  }
  for (let y = 0; y < size - 1; y += 1) {
    for (let x = 0; x < size - 1; x += 1) {
      const c = modules[y][x];
      if (c === modules[y][x + 1] && c === modules[y + 1][x] && c === modules[y + 1][x + 1]) score += 3;
    }
  }
  const pattern = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const reverse = pattern.slice().reverse();
  const match = (get) => {
    for (let i = 0; i + 11 <= size; i += 1) {
      let a = true;
      let b = true;
      for (let j = 0; j < 11; j += 1) {
        const v = get(i + j);
        if (v !== pattern[j]) a = false;
        if (v !== reverse[j]) b = false;
        if (!a && !b) break;
      }
      if (a) score += 40;
      if (b) score += 40;
    }
  };
  for (let y = 0; y < size; y += 1) match((i) => modules[y][i]);
  for (let x = 0; x < size; x += 1) match((i) => modules[i][x]);
  let dark = 0;
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) dark += modules[y][x];
  const total = size * size;
  score += Math.floor(Math.abs(dark * 20 - total * 10) / total) * 10;
  return score;
}

/**
 * 把一段文本编成二维码。
 * @param {string} text
 * @param {{ mask?: number }} [opts] 指定掩码（只给测试用，正常走罚分自动挑）
 * @returns {{ version: number, size: number, rows: string[] }}
 */
export function encode(text, opts) {
  const bytes = bytesOf(String(text == null ? '' : text));
  let version = 0;
  for (let v = 1; v <= MAX_VERSION; v += 1) {
    if (bytes.length <= capacityBytes(v)) { version = v; break; }
  }
  if (!version) throw new Error('内容太长，放不进二维码');
  const codewords = withEcc(dataBits(bytes, version), version);
  const { modules: base, isFunc, size } = drawFunctionPatterns(version);
  placeData(base, isFunc, size, codewords);

  let best = null;
  let bestScore = Infinity;
  const fixedMask = opts && Number.isInteger(opts.mask) ? opts.mask : -1;
  for (let mask = 0; mask < 8; mask += 1) {
    if (fixedMask >= 0 && mask !== fixedMask) continue;
    const trial = base.map((row) => row.slice());
    const trialFunc = isFunc.map((row) => row.slice());
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        if (trialFunc[y][x]) continue;
        if (maskHit(mask, x, y)) trial[y][x] ^= 1;
      }
    }
    applyFormat(trial, trialFunc, size, mask);
    const score = penalty(trial, size);
    if (score < bestScore) { bestScore = score; best = { trial, mask }; }
  }
  return {
    version,
    size,
    rows: best.trial.map((row) => row.join('')),
  };
}
