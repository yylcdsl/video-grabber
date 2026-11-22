// 直链 MP4 元信息探测（页面主世界，自包含）。
// 通过 Range 读取文件头/文件尾，解析 moov → mvhd(时长) + tkhd(宽高)。
// 不改动下载链路；探测失败只影响展示，不影响下载。

(function () {
  'use strict';

  var HEAD_BYTES = 128 * 1024;
  var TAIL_BYTES = 1024 * 1024;
  var MAX_MOOV = 4 * 1024 * 1024;

  function u32(u8, off) {
    return (
      ((u8[off] << 24) >>> 0) +
      (u8[off + 1] << 16) +
      (u8[off + 2] << 8) +
      u8[off + 3]
    );
  }

  function u64(u8, off) {
    return u32(u8, off) * 4294967296 + u32(u8, off + 4);
  }

  function fourcc(u8, off) {
    return String.fromCharCode(u8[off], u8[off + 1], u8[off + 2], u8[off + 3]);
  }

  function readBox(u8, off, end) {
    if (off + 8 > end) return null;
    var size = u32(u8, off);
    var type = fourcc(u8, off + 4);
    var header = 8;
    if (size === 1) {
      if (off + 16 > end) return null;
      size = u64(u8, off + 8);
      header = 16;
    } else if (size === 0) {
      size = end - off;
    }
    if (size < header) return null;
    return { type: type, start: off, size: size, header: header };
  }

  function eachBox(u8, start, end, fn) {
    var off = start;
    while (off + 8 <= end) {
      var box = readBox(u8, off, end);
      if (!box) return;
      var next = box.start + box.size;
      if (next <= off) return;
      fn(box);
      off = next;
    }
  }

  function findTopLevelMoov(u8) {
    var found = null;
    var off = 0;
    var end = u8.length;
    while (off + 8 <= end) {
      var box = readBox(u8, off, end);
      if (!box) break;
      if (box.type === 'moov' && box.start + box.size <= end) {
        found = box;
        break;
      }
      if (box.type === 'mdat') break; // moov 在文件尾部，头部窗口拿不到
      var next = box.start + box.size;
      if (next <= off) break;
      off = next;
    }
    return found;
  }

  function findMoovMarker(u8) {
    for (var i = u8.length - 4; i >= 4; i--) {
      if (u8[i] === 0x6d && u8[i + 1] === 0x6f && u8[i + 2] === 0x6f && u8[i + 3] === 0x76) {
        var boxStart = i - 4;
        var size = u32(u8, boxStart);
        if (size >= 8 && size <= MAX_MOOV) return { start: boxStart, size: size };
      }
    }
    return null;
  }

  function parseMvhd(u8, box) {
    var p = box.start + box.header;
    var version = u8[p];
    if (version === 1) {
      var timescale1 = u32(u8, p + 4 + 16);
      var duration1 = u64(u8, p + 4 + 20);
      return timescale1 > 0 ? duration1 / timescale1 : 0;
    }
    var timescale0 = u32(u8, p + 4 + 8);
    var duration0 = u32(u8, p + 4 + 12);
    return timescale0 > 0 ? duration0 / timescale0 : 0;
  }

  function parseTkhd(u8, box) {
    var p = box.start + box.header;
    var version = u8[p];
    var base = p + 4;
    var wOff = version === 1 ? base + 84 : base + 72;
    var width = u32(u8, wOff) / 65536;
    var height = u32(u8, wOff + 4) / 65536;
    return { width: width, height: height };
  }

  function parseTrak(u8, box) {
    var handler = '';
    var size = { width: 0, height: 0 };
    eachBox(u8, box.start + box.header, box.start + box.size, function (child) {
      if (child.type === 'hdlr') {
        var p = child.start + child.header;
        handler = fourcc(u8, p + 8);
      } else if (child.type === 'tkhd') {
        size = parseTkhd(u8, child);
      }
    });
    return { handler: handler, width: size.width, height: size.height };
  }

  function parseMoov(u8, moov) {
    var duration = 0;
    var width = 0;
    var height = 0;
    var fallback = { width: 0, height: 0 };
    var hasVideo = false;
    var hasAudio = false;

    eachBox(u8, moov.start + moov.header, moov.start + moov.size, function (child) {
      if (child.type === 'mvhd') {
        duration = parseMvhd(u8, child);
      } else if (child.type === 'trak') {
        var trak = parseTrak(u8, child);
        if (trak.handler === 'soun') hasAudio = true;
        if (trak.handler === 'vide') hasVideo = true;
        if (trak.width > 0 && trak.height > 0) {
          if (trak.handler === 'vide' && !width) {
            width = trak.width;
            height = trak.height;
          } else if (!fallback.width) {
            fallback = { width: trak.width, height: trak.height };
          }
        }
      }
    });

    if (!width && fallback.width) {
      width = fallback.width;
      height = fallback.height;
    }
    if (!duration && !width) return null;
    var meta = {
      duration: Math.round(duration * 1000) / 1000,
      width: Math.round(width),
      height: Math.round(height)
    };
    // 只有视频轨、没有音频轨：这是音画分离流的一条，下载后会是无声视频
    if (hasVideo && !hasAudio) meta.noAudio = true;
    return meta;
  }

  async function fetchWindow(url, start, end, limit) {
    var res = await fetch(url, {
      headers: { Range: 'bytes=' + start + '-' + end },
      credentials: 'include',
      cache: 'no-store'
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);

    var total = 0;
    var cr = res.headers.get('content-range');
    if (cr) {
      var m = cr.match(/\/\s*(\d+)/);
      if (m) total = Number(m[1]) || 0;
    }
    if (!total) total = Number(res.headers.get('content-length')) || 0;

    var ranged = res.status === 206;

    if (!res.body || !res.body.getReader) {
      var whole = new Uint8Array(await res.arrayBuffer());
      return {
        bytes: whole.length > limit ? whole.subarray(0, limit) : whole,
        total: total,
        ranged: ranged
      };
    }

    var reader = res.body.getReader();
    var parts = [];
    var got = 0;
    while (got < limit) {
      var step = await reader.read();
      if (step.done) break;
      parts.push(step.value);
      got += step.value.length;
    }
    try {
      await reader.cancel();
    } catch (e) {
      /* ignore */
    }

    var out = new Uint8Array(Math.min(got, limit));
    var off = 0;
    for (var i = 0; i < parts.length; i++) {
      var need = Math.min(parts[i].length, out.length - off);
      if (need <= 0) break;
      out.set(parts[i].subarray(0, need), off);
      off += need;
    }
    return { bytes: out, total: total, ranged: ranged };
  }

  async function probeMp4(url) {
    var head = await fetchWindow(url, 0, HEAD_BYTES - 1, HEAD_BYTES);
    var meta = null;

    var moov = findTopLevelMoov(head.bytes);
    if (moov) meta = parseMoov(head.bytes, moov);

    if (!meta && head.ranged && head.total > HEAD_BYTES) {
      var tailStart = Math.max(0, head.total - TAIL_BYTES);
      var tail = await fetchWindow(url, tailStart, head.total - 1, TAIL_BYTES);
      var marker = findMoovMarker(tail.bytes);
      if (marker) {
        if (marker.start + marker.size <= tail.bytes.length) {
          meta = parseMoov(tail.bytes, { start: marker.start, size: marker.size, header: 8 });
        } else {
          var absStart = tailStart + marker.start;
          var exact = await fetchWindow(url, absStart, absStart + marker.size - 1, marker.size);
          meta = parseMoov(exact.bytes, { start: 0, size: marker.size, header: 8 });
        }
      }
    }

    if (!meta) return null;
    if (head.total > 0) meta.filesize = head.total;
    return meta;
  }

  globalThis.__vgMp4Probe = { probeMp4: probeMp4 };
})();
