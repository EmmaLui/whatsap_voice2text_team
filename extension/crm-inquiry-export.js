// 把《广告询盘分析日报》画成长图（PNG，宽 1080、2 倍清晰度），方便发微信 / WhatsApp。
// 在这台电脑上用 canvas 画，不连网、不用第三方库；图里只有汇总数字和国家名，没有客户名字、号码、头像。
(() => {
  const CRM = globalThis.CRM;
  const W = 1080, PAD = 56;
  const FONT = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
  const C = {bg:'#f4f5f6', card:'#ffffff', text:'#15191e', text2:'#545d68', text3:'#8a929b', brand:'#0b6b5d', brandDark:'#08483f',
    line:'#e6e9ec', high:'#0f7a55', normal:'#3b74d4', shallow:'#b4bcc5', pending:'#d2691e',
    green:'#0f7a55', yellow:'#a87d00', orange:'#c4560f', red:'#c8333a'};
  const TONE = {green:C.green, yellow:C.yellow, orange:C.orange, red:C.red};

  // 按宽度折行：中文逐字，英文和数字按词
  function wrap(ctx, text, width) {
    const tokens = String(text ?? '').match(/[A-Za-z0-9.,:%+\-–—/()$#&'’]+|\s+|[\s\S]/gu) || [];
    const lines = [];
    let cur = '';
    for (const tok of tokens) {
      const next = cur + tok;
      if (cur && ctx.measureText(next).width > width) {
        lines.push(cur.trimEnd());
        cur = tok.trimStart();
      } else cur = next;
    }
    if (cur.trim()) lines.push(cur.trimEnd());
    return lines.length ? lines : [''];
  }

  // 同一套排版跑两遍：第一遍只量高度，第二遍真的画
  function paint(ctx, blocks, draw) {
    let y = 0;
    const font = (size, weight = 400) => { ctx.font = weight + ' ' + size + 'px ' + FONT; };
    const text = (s, x, yy, color) => { if (draw) { ctx.fillStyle = color; ctx.fillText(s, x, yy); } };
    const rect = (x, yy, w, h, color, r = 0) => {
      if (!draw) return;
      ctx.fillStyle = color;
      ctx.beginPath();
      if (r && ctx.roundRect) ctx.roundRect(x, yy, w, h, r); else ctx.rect(x, yy, w, h);
      ctx.fill();
    };
    const para = (s, x, width, size, color, weight = 400, lh = 1.55) => {
      font(size, weight);
      for (const line of wrap(ctx, s, width)) { y += size * lh; text(line, x, y - size * (lh - 1) / 2 - 2, color); }
    };
    ctx.textBaseline = 'alphabetic';
    for (const b of blocks) {
      if (b.t === 'head') {
        const top = y;
        font(42, 700);
        const titleLines = wrap(ctx, b.title, W - PAD * 2);
        const h = 64 + titleLines.length * 58 + b.lines.length * 36 + 40;
        rect(0, top, W, h, C.brand);
        rect(0, top + h - 6, W, 6, C.brandDark);
        y += 64;
        for (const line of titleLines) { y += 58; font(42, 700); text(line, PAD, y - 12, '#ffffff'); }
        y += 10;
        for (const line of b.lines) { y += 36; font(24, 400); text(line, PAD, y - 8, 'rgba(255,255,255,0.86)'); }
        y = top + h + 12;
      } else if (b.t === 'section') {
        y += 44;
        font(32, 700);
        text(b.icon + ' ' + b.title, PAD, y, C.text);
        y += 18;
        rect(PAD, y, W - PAD * 2, 2, C.line);
        y += 10;
      } else if (b.t === 'kpis') {
        const colW = (W - PAD * 2 - 16) / 2;
        for (let i = 0; i < b.items.length; i += 2) {
          const pair = b.items.slice(i, i + 2);
          let rowH = 0;
          const heights = pair.map(([, v]) => { font(28, 600); return wrap(ctx, v, colW - 36).length; });
          rowH = 34 + Math.max(...heights) * 40 + 18;
          pair.forEach(([k, v], j) => {
            const x = PAD + j * (colW + 16), top = y + 10;
            rect(x, top, colW, rowH, C.card, 14);
            font(21, 400);
            text(k, x + 18, top + 32, C.text3);
            font(28, 600);
            wrap(ctx, v, colW - 36).forEach((line, n) => text(line, x + 18, top + 72 + n * 40, C.text));
          });
          y += rowH + 12;
        }
      } else if (b.t === 'label') {
        y += 16;
        para(b.text, PAD, W - PAD * 2, 24, C.text2, 700);
      } else if (b.t === 'text') {
        y += 6;
        para(b.text, PAD, W - PAD * 2, b.muted ? 22 : 25, b.muted ? C.text3 : C.text);
      } else if (b.t === 'bullets') {
        for (const item of b.items) {
          y += 6;
          const start = y;
          para(item, PAD + 26, W - PAD * 2 - 26, 23, C.text);
          if (draw) { ctx.fillStyle = C.brand; ctx.beginPath(); ctx.arc(PAD + 8, start + 22, 4.5, 0, Math.PI * 2); ctx.fill(); }
        }
      } else if (b.t === 'country') {
        y += 16;
        const top = y;
        font(22, 400);
        const bodyH = b.lines.reduce((n, l) => n + wrap(ctx, l, W - PAD * 2 - 44).length * 34, 0);
        const h = 70 + 26 + bodyH + 22;
        rect(PAD, top, W - PAD * 2, h, C.card, 16);
        font(30, 700);
        text(b.flag + ' ' + b.name, PAD + 22, top + 48, C.text);
        // 质量构成小条
        const total = b.stack.high + b.stack.normal + b.stack.shallow + b.stack.pending;
        const bw = 300, bx = W - PAD - 22 - bw;
        let x = bx;
        if (total) {
          for (const [k, color] of [['high', C.high], ['normal', C.normal], ['shallow', C.shallow], ['pending', C.pending]]) {
            if (!b.stack[k]) continue;
            const w = Math.max(4, b.stack[k] / total * bw - 3);
            rect(x, top + 30, w, 14, color, 3);
            x += w + 3;
          }
        } else rect(bx, top + 30, bw, 14, C.line, 3);
        y = top + 70;
        for (const line of b.lines) para(line, PAD + 22, W - PAD * 2 - 44, 22, C.text2, 400, 1.55);
        y = top + h;
      } else if (b.t === 'rec') {
        y += 22;
        para(b.title, PAD, W - PAD * 2, 25, TONE[b.tone] || C.text, 700);
        if (!b.items.length) { y += 4; para('暂无', PAD + 26, W - PAD * 2, 22, C.text3); }
        for (const r of b.items) {
          y += 10;
          const top = y;
          font(22, 400);
          const inner = W - PAD * 2 - 48;
          const parts = [['数据发现', r.found], ['可能原因', r.why], ['建议动作', r.act]];
          const h = 54 + parts.reduce((n, [k, v]) => n + wrap(ctx, k + '：' + v, inner).length * 34, 0) + 14;
          rect(PAD, top, W - PAD * 2, h, C.card, 14);
          rect(PAD, top, 6, h, TONE[b.tone] || C.line, 3);
          font(25, 700);
          text((r.flag ? r.flag + ' ' : '') + r.zh, PAD + 24, top + 40, C.text);
          y = top + 54;
          for (const [k, v] of parts) para(k + '：' + v, PAD + 24, inner, 22, k === '建议动作' ? C.text : C.text2, k === '建议动作' ? 600 : 400);
          y = top + h;
        }
      }
    }
    y += 40;
    font(20, 400);
    text('元启重卡 · WhatsApp 插件根据本机统计生成 · 不含客户名字、号码和头像', PAD, y, C.text3);
    y += 36;
    return y;
  }

  // 生成 PNG 并下载。没有 canvas（比如测试环境）时返回 false
  async function exportPng(blocks, filename) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext?.('2d');
    if (!ctx) return false;
    const height = Math.ceil(paint(ctx, blocks, false));
    const scale = height * 2 > 32000 ? Math.max(1, 32000 / height) : 2;
    canvas.width = Math.round(W * scale);
    canvas.height = Math.round(height * scale);
    const g = canvas.getContext('2d');
    g.scale(scale, scale);
    g.fillStyle = C.bg;
    g.fillRect(0, 0, W, height);
    paint(g, blocks, true);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) return false;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return true;
  }

  CRM.inqExport = {exportPng, wrap};
})();
