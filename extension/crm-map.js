// 询盘分析的非洲地图：国界来自本地打包的 Natural Earth 1:50m（crm-geo.js），不连任何在线地图或 CDN。
// 没有询盘的国家灰色，有询盘的按数量（或比率）从浅到深的绿色；比率模式下没有新增的国家算不出比率，画斜纹表示「未知」。
// 悬停看数字，点击选中（再点一次取消），可以放大、拖动、复位。不用发光、3D、飞线。
(() => {
  const CRM = globalThis.CRM;
  const U = CRM.ui, I = CRM.inq;
  const {make, button} = U;
  const SVG = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs = {}) => {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  };
  const MAX_K = 6;

  function countrySummary(c, total, mode) {
    const lines = [];
    lines.push(make('strong', '', c.zh + (c.en ? ' ' + c.en : '')));
    if (!c.stats || (!c.stats.new && !c.stats.calls)) {
      lines.push(make('span', 'muted', '这段时间没有新询盘'));
      return lines;
    }
    const s = c.stats;
    lines.push(make('span', '', '新增 ' + s.new + ' 位 · 高质量 ' + s.high + ' · 高质量率 ' + I.fmtRate(s.highRate)));
    // 质量构成小条：高质量、普通、浅层、待分析
    if (s.new) {
      const bar = make('span', 'tip-stack');
      for (const level of I.LEVELS) {
        if (!s[level]) continue;
        const seg = make('i', 'qseg-' + level);
        seg.style.flex = String(s[level]);
        bar.append(seg);
      }
      lines.push(bar);
      lines.push(make('span', 'muted', I.LEVELS.filter(l => s[l]).map(l => I.LEVEL_SHORT[l] + ' ' + s[l]).join(' · ')));
    }
    if (s.new) lines.push(make('span', 'muted', '实质互动 ' + (s.real || 0) + ' · 仅广告话术 ' + (s.prefill || 0)));
    lines.push(make('span', 'muted', '占全部新增 ' + I.fmtShare(I.rate(s.new, total)) + (s.calls ? ' · 仅来电 ' + s.calls : '')));
    if (s.new && s.new < 5) lines.push(make('span', 'tip-warn', '样本少于 5 位，比率仅供参考'));
    return lines;
  }

  // box：放地图的容器；opts：{stats, total, mode, selected, onSelect, view, rowsOf(iso) → 这个国家的客户行}
  function renderMap(box, opts) {
    const geo = CRM.geo;
    const W = geo.width, H = geo.height;
    const view = opts.view;                      // {k, cx, cy}：由页面保存，重画时保持缩放和位置
    if (!view.k) Object.assign(view, {k:1, cx:W / 2, cy:H / 2});
    const mode = opts.mode;
    const rate = mode === 'effRate' || mode === 'highRate';
    const values = geo.countries.map(c => I.mapValue(opts.stats.get(c.iso), mode));
    const max = Math.max(0, ...values.map(v => (rate ? 0 : v.value || 0)));

    const frame = make('div', 'map-frame');
    const svg = svgEl('svg', {class:'map-svg', role:'img', 'aria-label':'非洲各国询盘分布图', preserveAspectRatio:'xMidYMid meet'});
    const defs = svgEl('defs');
    const hatch = svgEl('pattern', {id:'map-hatch', width:'6', height:'6', patternUnits:'userSpaceOnUse',
      patternTransform:'rotate(45)'});
    hatch.append(svgEl('rect', {width:'6', height:'6', class:'map-hatch-bg'}), svgEl('line', {x1:'0', y1:'0', x2:'0', y2:'6', class:'map-hatch-line'}));
    defs.append(hatch);
    const land = svgEl('path', {d:geo.land, class:'map-land'});
    const layer = svgEl('g', {class:'map-countries'});
    const labels = svgEl('g', {class:'map-labels'});
    svg.append(defs, land, layer, labels);

    const paths = new Map();
    let selectedPath = null;
    geo.countries.forEach((c, i) => {
      const v = values[i];
      const stats = opts.stats.get(c.iso);
      const b = I.bin(v.value, mode, max);
      const cls = ['map-c', b >= 0 ? 'b' + b : b === -1 ? 'zero' : 'unknown'];
      if (rate && stats?.new && stats.new < 5) cls.push('few');
      if (c.iso === opts.selected) cls.push('is-sel');
      const p = svgEl('path', {d:c.d, class:cls.join(' '), 'vector-effect':'non-scaling-stroke'});
      p.dataset.iso = c.iso;
      if (stats?.new || stats?.calls) {
        p.setAttribute('tabindex', '0');
        p.setAttribute('role', 'button');
        p.setAttribute('aria-label', c.zh + '，新增 ' + (stats.new || 0) + ' 位');
      }
      CRM.charts.richTip(p, () => {
        const parts = countrySummary({...c, stats}, opts.total, mode);
        const rows = opts.rowsOf?.(c.iso) || [];
        if (rows.length) {
          const faces = make('span', 'tip-faces');
          for (const r of rows.slice(0, 5)) faces.append(U.avatar(r, 'xs'));
          if (rows.length > 5) faces.append(make('span', 'tip-more', '+' + (rows.length - 5)));
          parts.push(faces);
        }
        return parts;
      });
      const pick = () => { if (!dragged) opts.onSelect(c.iso === opts.selected ? '' : c.iso); };
      p.addEventListener('click', pick);
      p.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
      paths.set(c.iso, p);
      if (c.iso === opts.selected) selectedPath = p;
      layer.append(p);
    });
    if (selectedPath) layer.append(selectedPath);           // 选中的国家放到最上层，描边不被邻国盖住

    // —— 缩放和拖动 ——
    let dragged = false;
    const size = () => ({w:W / view.k, h:H / view.k});
    function clamp() {
      const {w, h} = size();
      view.cx = Math.min(W - w / 2, Math.max(w / 2, view.cx));
      view.cy = Math.min(H - h / 2, Math.max(h / 2, view.cy));
    }
    function apply() {
      clamp();
      const {w, h} = size();
      svg.setAttribute('viewBox', [view.cx - w / 2, view.cy - h / 2, w, h].map(n => n.toFixed(1)).join(' '));
      placeLabels();
      zoomOut.disabled = view.k <= 1;
      zoomIn.disabled = view.k >= MAX_K;
      reset.disabled = view.k === 1;
    }
    function zoom(factor, at) {
      const k = Math.min(MAX_K, Math.max(1, view.k * factor));
      if (at) {
        // 以鼠标位置为中心缩放
        view.cx = at.x + (view.cx - at.x) * view.k / k;
        view.cy = at.y + (view.cy - at.y) * view.k / k;
      }
      view.k = k;
      apply();
    }
    const userPoint = e => {
      const r = svg.getBoundingClientRect();
      const {w, h} = size();
      const s = Math.min(r.width / w, r.height / h) || 1;
      const ox = (r.width - w * s) / 2, oy = (r.height - h * s) / 2;
      return {x:view.cx - w / 2 + (e.clientX - r.left - ox) / s, y:view.cy - h / 2 + (e.clientY - r.top - oy) / s, s};
    };
    svg.addEventListener('wheel', e => {
      // 只有按住 Ctrl / ⌘ 滚动（触控板双指捏合也是这样）才缩放；普通滚动照常滚页面
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoom(e.deltaY < 0 ? 1.25 : 0.8, userPoint(e));
    }, {passive:false});
    let drag = null;
    svg.addEventListener('pointerdown', e => {
      if (e.button !== 0 || view.k <= 1) return;
      drag = {x:e.clientX, y:e.clientY, cx:view.cx, cy:view.cy, s:userPoint(e).s, moved:false};
    });
    svg.addEventListener('pointermove', e => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      if (!drag.moved) { drag.moved = true; svg.setPointerCapture?.(e.pointerId); svg.classList.add('is-dragging'); CRM.charts.hideTip(); }
      view.cx = drag.cx - dx / drag.s;
      view.cy = drag.cy - dy / drag.s;
      clamp();
      const {w, h} = size();
      svg.setAttribute('viewBox', [view.cx - w / 2, view.cy - h / 2, w, h].map(n => n.toFixed(1)).join(' '));
    });
    const endDrag = e => {
      if (!drag) return;
      if (drag.moved) {
        dragged = true;
        setTimeout(() => { dragged = false; }, 0);
        svg.releasePointerCapture?.(e.pointerId);
        svg.classList.remove('is-dragging');
        placeLabels();
      }
      drag = null;
    };
    svg.addEventListener('pointerup', endDrag);
    svg.addEventListener('pointercancel', endDrag);

    const tools = make('div', 'map-tools');
    const zoomIn = button('', () => zoom(1.5), 'icon-btn', {icon:'zoomIn', aria:'放大', title:'放大（也可以按住 Ctrl 滚动）'});
    const zoomOut = button('', () => zoom(1 / 1.5), 'icon-btn', {icon:'zoomOut', aria:'缩小', title:'缩小'});
    const reset = button('', () => { Object.assign(view, {k:1, cx:W / 2, cy:H / 2}); apply(); }, 'icon-btn', {icon:'maximize', aria:'复位', title:'复位到整个非洲'});
    tools.append(zoomIn, zoomOut, reset);

    // —— 国名标签：重点市场总显示，其他有询盘的放得下才显示；互相不重叠 ——
    function placeLabels() {
      labels.replaceChildren();
      const r = svg.getBoundingClientRect?.() || {width:0};
      const {w, h} = size();
      const px = r.width ? Math.min(r.width / w, (r.height || r.width) / h) : 0.6 * view.k;   // 每个地图单位多少像素
      const unit = 1 / (px || 0.6);
      const x0 = view.cx - w / 2, y0 = view.cy - h / 2;
      const items = [];
      for (const c of geo.countries) {
        const s = opts.stats.get(c.iso);
        const key = I.KEY_MARKETS.includes(c.iso);
        const count = s?.new || 0;
        if (!key && !count) continue;
        // 小国家（屏幕上不到 24 像素宽）没询盘的就不标
        const span = (c.box[2] - c.box[0]) * px;
        if (!count && span < 24) continue;
        const v = rate ? I.fmtRate(s?.[mode] ?? null) : String(s?.[mode] || 0);
        items.push({c, text:c.zh, value:count || rate ? v : '', pri:(count ? 1000 + count : 0) + (key ? 500 : 0) + (c.iso === opts.selected ? 5000 : 0)});
      }
      items.sort((a, b) => b.pri - a.pri);
      const placed = [];
      const hits = (b) => placed.some(p => b.x < p.x + p.w && b.x + b.w > p.x && b.y < p.y + p.h && b.y + b.h > p.y);
      for (const it of items) {
        const fs = 12 * unit;
        const wpx = it.text.length * 12 + (it.value ? 6 + String(it.value).length * 7.2 : 0) + 6;
        const bw = wpx * unit, bh = 17 * unit;
        const cx = it.c.x, cy = it.c.y;
        const tries = [[0, 0], [0, -bh * 1.05], [0, bh * 1.05], [bw * 0.62, 0], [-bw * 0.62, 0], [0, -bh * 2], [0, bh * 2]];
        let spot = null;
        const fits = b => !(b.x < x0 || b.y < y0 || b.x + b.w > x0 + w || b.y + b.h > y0 + h) && !hits(b);
        for (const [dx, dy] of tries) {
          const b = {x:cx + dx - bw / 2, y:cy + dy - bh / 2, w:bw, h:bh};
          if (fits(b)) { spot = b; break; }
        }
        // 国名放不下：有询盘的只标数字（悬停看国名）
        if (!spot && it.value && it.value !== '0' && it.value !== '—') {
          const vw = (String(it.value).length * 7.4 + 8) * unit;
          for (const [dx, dy] of [[0, 0], [0, -bh], [0, bh]]) {
            const b = {x:cx + dx - vw / 2, y:cy + dy - bh / 2, w:vw, h:bh};
            if (fits(b)) { spot = b; it.text = ''; break; }
          }
        }
        if (!spot) continue;
        placed.push(spot);
        const t = svgEl('text', {x:(spot.x + spot.w / 2).toFixed(1), y:(spot.y + spot.h / 2).toFixed(1),
          class:'map-label' + (it.value && it.value !== '0' && it.value !== '—' ? '' : ' is-dim'),
          'font-size':fs.toFixed(2), 'stroke-width':(3 * unit).toFixed(2)});
        if (it.text) {
          const name = svgEl('tspan', {class:'map-label-name'});
          name.textContent = it.text;
          t.append(name);
        }
        if (it.value) {
          const val = svgEl('tspan', {class:'map-label-value', dx:it.text ? (4 * unit).toFixed(2) : '0'});
          val.textContent = it.value;
          t.append(val);
        }
        labels.append(t);
      }
    }

    // —— 图例 ——
    const leg = make('div', 'map-legend');
    const names = I.legend(mode, max);
    const scale = make('div', 'map-scale');
    names.forEach((n, i) => {
      if (!n && !rate) return;
      const item = make('span', 'map-key');
      item.append(make('i', 'sw b' + i), make('span', '', n));
      scale.append(item);
    });
    const zero = make('span', 'map-key');
    zero.append(make('i', 'sw zero'), make('span', '', '无询盘'));
    leg.append(make('span', 'map-legend-title', (I.MODES.find(m => m.key === mode)?.label || '') + (rate ? '' : '（位）')), scale, zero);
    if (rate) {
      const unk = make('span', 'map-key');
      unk.append(make('i', 'sw unknown'), make('span', '', '无新增，比率无法计算'));
      const few = make('span', 'map-key');
      few.append(make('i', 'sw few'), make('span', '', '虚线边：样本少于 5 位'));
      leg.append(unk, few);
    }
    frame.append(svg, tools);
    box.replaceChildren(frame, leg);
    apply();
    // 第一次插进页面后才知道实际宽度，再排一次标签
    (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : setTimeout)(() => placeLabels());
    return {svg, paths, view, placeLabels};
  }

  CRM.renderMap = renderMap;
})();
