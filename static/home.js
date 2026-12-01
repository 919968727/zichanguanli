/* ============================================================
 * home.js —— 编辑器内嵌「工作台」首页视图
 * 数据源：/api/home/summary；对外暴露 window.HomeView.show/hide/refresh
 * ============================================================ */
(function () {
  'use strict';

  var PALETTE = ['#6366f1', '#0ea5e9', '#f472b6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#14b8a6', '#84cc16', '#f97316'];
  var STATUS_COLORS = { '在用': '#10b981', '闲置': '#94a3b8', '维修中': '#f59e0b', '故障': '#ef4444', '报废': '#64748b' };
  var charts = {};
  var summary = null;
  var csrf = (typeof CSRF === 'string') ? CSRF : '';
  var view, placeholder, editorWrap, menuHome;

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fetchJSON(url, opts) {
    var o = opts || {};
    var headers = { 'Accept': 'application/json' };
    if (o.body) headers['Content-Type'] = 'application/json';
    if (o.method && o.method !== 'GET') headers['X-CSRF-Token'] = csrf;
    return fetch(url, {
      method: o.method || 'GET', credentials: 'same-origin',
      headers: headers, body: o.body ? JSON.stringify(o.body) : undefined
    }).then(function (resp) {
      if (resp.status === 401) { window.location.href = '/'; throw new Error('未登录'); }
      return resp.json().then(function (body) {
        if (!resp.ok) throw new Error(body && body.msg ? body.msg : ('请求失败 ' + resp.status));
        return body;
      });
    });
  }

  function renderKpis(a) {
    var sc = a.status_counts || {};
    var items = [
      { label: '设备总数', value: a.total || 0, color: '#4f46e5', foot: '当前账号名下全部资产' },
      { label: '在用设备', value: sc['在用'] || 0, color: '#059669', foot: '状态正常，可正常使用' },
      { label: '维修中', value: sc['维修中'] || 0, color: '#d97706', foot: '需跟进维修进度' },
      { label: '故障设备', value: sc['故障'] || 0, color: '#dc2626', foot: '需尽快处理' },
      { label: '待接收调拨', value: a.incoming_count || 0, color: '#0284c7', foot: '转移给你的资产' },
      { label: '业务台账', value: summary.ledger_count || 0, color: '#7c3aed', foot: '可访问的台账数量' }
    ];
    $('hvKpis').innerHTML = items.map(function (it) {
      return '<div class="hv-kpi" style="--kpi-color:' + it.color + '">' +
        '<div class="hv-kpi-label">' + esc(it.label) + '</div>' +
        '<div class="hv-kpi-value">' + esc(it.value) + '</div>' +
        '<div class="hv-kpi-foot">' + esc(it.foot) + '</div></div>';
    }).join('');
  }

  function destroyCharts() {
    Object.keys(charts).forEach(function (k) { try { charts[k].destroy(); } catch (e) {} });
    charts = {};
  }

  function tooltip() {
    return {
      backgroundColor: 'rgba(255,255,255,.97)', borderColor: '#e2e8f0', borderWidth: 1,
      padding: 9, cornerRadius: 6, titleColor: '#1e293b', bodyColor: '#334155'
    };
  }

  function prepareCanvas(id) {
    var el = $(id);
    if (!el) return null;
    var wrap = el.parentElement;
    if (wrap.querySelector('.hv-empty')) wrap.innerHTML = '<canvas id="' + id + '"></canvas>';
    return $(id);
  }

  function drawStatus(a) {
    var canvas = prepareCanvas('hvChartStatus');
    if (!canvas) return;
    var labels = a.statuses || [];
    var vals = labels.map(function (s) { return (a.status_counts || {})[s] || 0; });
    if (!vals.some(function (v) { return v > 0; })) {
      canvas.parentElement.innerHTML = '<div class="hv-empty">暂无设备数据</div>'; return;
    }
    charts.status = new Chart(canvas.getContext('2d'), {
      type: 'doughnut',
      data: { labels: labels, datasets: [{
        data: vals, backgroundColor: labels.map(function (s) { return STATUS_COLORS[s] || '#94a3b8'; }),
        borderColor: '#fff', borderWidth: 2
      }] },
      options: { responsive: true, maintainAspectRatio: false, cutout: '58%',
        plugins: { legend: { position: 'right', labels: { color: '#475569', padding: 12, boxWidth: 12 } },
          tooltip: Object.assign(tooltip(), { callbacks: { label: function (ctx) {
            var total = ctx.dataset.data.reduce(function (x, y) { return x + y; }, 0);
            var pct = total ? (ctx.parsed / total * 100).toFixed(1) : 0;
            return ctx.label + '：' + ctx.parsed + ' 台 (' + pct + '%)';
          } } }) } }
    });
  }

  function drawBars(id, list, horizontal) {
    var canvas = prepareCanvas(id);
    if (!canvas) return;
    if (!list || !list.length) { canvas.parentElement.innerHTML = '<div class="hv-empty">暂无数据</div>'; return; }
    charts[id] = new Chart(canvas.getContext('2d'), {
      type: 'bar',
      data: { labels: list.map(function (x) { return x.label; }), datasets: [{
        label: '数量', data: list.map(function (x) { return x.value; }),
        backgroundColor: list.map(function (x, i) { return PALETTE[i % PALETTE.length]; }),
        borderRadius: 5, borderSkipped: false
      }] },
      options: {
        indexAxis: horizontal ? 'y' : 'x', responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: tooltip() },
        scales: horizontal
          ? { x: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: '#f1f5f9' } },
              y: { grid: { display: false }, ticks: { color: '#64748b' } } }
          : { y: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: '#f1f5f9' } },
              x: { grid: { display: false }, ticks: { color: '#64748b', maxRotation: 45 } } }
      }
    });
  }

  function drawTrend(a) {
    var canvas = prepareCanvas('hvChartTrend');
    if (!canvas) return;
    var months = a.months || [];
    if (!months.length) { canvas.parentElement.innerHTML = '<div class="hv-empty">暂无入库记录</div>'; return; }
    charts.trend = new Chart(canvas.getContext('2d'), {
      type: 'line',
      data: { labels: months.map(function (x) { return x.label; }), datasets: [{
        label: '入库数', data: months.map(function (x) { return x.value; }),
        borderColor: '#4f46e5', backgroundColor: 'rgba(99,102,241,.12)',
        fill: true, tension: .3, pointRadius: 4, pointBackgroundColor: '#4f46e5'
      }] },
      options: { responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: tooltip() },
        scales: { y: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: '#f1f5f9' } },
                  x: { grid: { display: false }, ticks: { color: '#64748b' } } } }
    });
  }

  function mapColor(t) { return 'hsl(217 88% ' + (92 - 44 * t) + '%)'; }
  var mapState = null;

  function pointInMap(x, y, prov, xy) {
    for (var r = 0; r < prov.rings.length; r++) {
      var ring = prov.rings[r], inside = false;
      for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        var a = xy(ring[i]), b = xy(ring[j]);
        if (((a[1] > y) !== (b[1] > y)) &&
            (x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0])) inside = !inside;
      }
      if (inside) return true;
    }
    return false;
  }

  function drawMap(list) {
    var canvas = document.getElementById('hvChartMap');
    if (!canvas) return;
    var dpr = window.devicePixelRatio || 1;
    var box = canvas.parentElement.getBoundingClientRect();
    var W = Math.max(300, Math.round(box.width - 28));
    var H = Math.max(240, Math.round(box.height - 18));
    canvas.width = W * dpr; canvas.height = H * dpr;
    canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
    var ctx = canvas.getContext('2d');
    var counts = {}, values = [];
    (list || []).forEach(function (x) { counts[x.label] = x.value; values.push(x.value); });
    var max = Math.max.apply(null, values.concat([1]));
    var legend = document.getElementById('hvMapLegend');
    if (legend) {
      var html = '<span>0</span>';
      [0, .25, .5, .75, 1].forEach(function (t) { html += '<i style="background:' + mapColor(t) + '"></i>'; });
      legend.innerHTML = html + '<span>' + max + ' 台</span>';
    }
    var tip = document.getElementById('hvMapTip');
    if (!tip) {
      tip = document.createElement('div');
      tip.id = 'hvMapTip'; tip.className = 'hv-map-tip hidden';
      canvas.parentElement.appendChild(tip);
    }
    var map = window.CHINA_MAP || [];
    if (!map.length) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#94a3b8'; ctx.font = '13px sans-serif';
      ctx.fillText('地图数据未加载', 16, 28); mapState = null; return;
    }
    var minLon = 73, maxLon = 135, minLat = 17, maxLat = 54;
    var s = Math.min(W / (maxLon - minLon), H / (maxLat - minLat));
    var ox = (W - (maxLon - minLon) * s) / 2, oy = (H - (maxLat - minLat) * s) / 2;
    function xy(p) { return [ox + (p[0] - minLon) * s, oy + (maxLat - p[1]) * s]; }
    function paint(hoverName) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.save();
      ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.clip();
      map.forEach(function (prov) {
        var n = counts[prov.name] || 0, hit = hoverName === prov.name;
        ctx.beginPath();
        prov.rings.forEach(function (ring) {
          ring.forEach(function (p, i) {
            var q = xy(p);
            if (i === 0) ctx.moveTo(q[0], q[1]); else ctx.lineTo(q[0], q[1]);
          });
          ctx.closePath();
        });
        ctx.fillStyle = hit ? '#2563eb' : (n ? mapColor(Math.sqrt(n / max)) : '#eef2f7');
        ctx.fill();
        ctx.strokeStyle = hit ? '#1e3a8a' : '#fff'; ctx.lineWidth = hit ? 1.6 : .8; ctx.stroke();
      });
      map.forEach(function (prov) {
        var n = counts[prov.name] || 0;
        if (!n || !prov.c) return;
        var q = xy(prov.c);
        ctx.beginPath(); ctx.arc(q[0], q[1], 10, 0, Math.PI * 2);
        ctx.fillStyle = hoverName === prov.name ? '#1e3a8a' : '#1d4ed8'; ctx.fill();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.fillStyle = '#fff'; ctx.font = 'bold 10px sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(String(n), q[0], q[1] + .5);
      });
      ctx.restore();
    }
    paint(null);
    mapState = { map: map, counts: counts, xy: xy, tip: tip, paint: paint, canvas: canvas };
  }

  function drawOrgDoughnut(a) {
    var canvas = prepareCanvas('hvChartOrg');
    if (!canvas) return;
    var list = (a.org_counts || []).filter(function (x) { return x.value > 0; });
    if (!list.length) { canvas.parentElement.innerHTML = '<div class="hv-empty">暂无组织数据</div>'; return; }
    var total = list.reduce(function (s, x) { return s + x.value; }, 0);
    charts.org = new Chart(canvas.getContext('2d'), {
      type: 'doughnut',
      data: { labels: list.map(function (x) { return x.label; }), datasets: [{
        data: list.map(function (x) { return x.value; }),
        backgroundColor: list.map(function (x, i) { return PALETTE[i % PALETTE.length]; }),
        borderColor: '#fff', borderWidth: 2
      }] },
      options: { responsive: true, maintainAspectRatio: false, cutout: '58%',
        plugins: { legend: { position: 'right', labels: { color: '#475569', padding: 12, boxWidth: 12 } },
          tooltip: Object.assign(tooltip(), { callbacks: { label: function (ctx) {
            var pct = total ? (ctx.parsed / total * 100).toFixed(1) : 0;
            return ctx.label + '：' + ctx.parsed + ' 台 (' + pct + '%)';
          } } }) } }
    });
  }

  function renderCharts(a) {
    destroyCharts();
    drawMap(a.province_counts || []);
    if (!window.Chart) return;
    Chart.defaults.color = '#64748b';
    Chart.defaults.borderColor = '#e2e8f0';
    drawStatus(a);
    drawBars('hvChartType', (a.types || []).slice(0, 8), false);
    drawBars('hvChartLoc', (a.locations || []).slice(0, 10), true);
    drawTrend(a);
    drawOrgDoughnut(a);
  }

  function attentionAct(it) {
    if (it.kind === 'transfer') return { label: '接收', act: 'receive' };
    if (it.kind === 'repair' || it.kind === 'fault') return { label: '标记修复', act: 'fix' };
    return { label: '查看', act: 'open' };
  }

  function renderAttention(a) {
    var list = a.attention || [];
    $('hvAttentionCount').textContent = list.length + ' 项';
    if (!list.length) {
      $('hvAttentionList').innerHTML = '<div class="hv-empty">当前没有待关注问题</div>';
      return;
    }
    $('hvAttentionList').innerHTML = list.map(function (it, i) {
      var op = attentionAct(it);
      return '<div class="hv-att-item ' + esc(it.level) + '">' +
        '<div class="hv-att-main">' +
          '<div class="hv-att-title">' + esc(it.title) + '</div>' +
          '<div class="hv-att-detail">' + esc(it.detail) + '</div>' +
        '</div>' +
        '<button type="button" class="hv-att-act" data-i="' + i + '" data-act="' + op.act + '">' + op.label + '</button>' +
      '</div>';
    }).join('');
    Array.prototype.forEach.call($('hvAttentionList').querySelectorAll('[data-act]'), function (btn) {
      btn.addEventListener('click', function () { handleAttention(list[parseInt(btn.dataset.i, 10)], btn.dataset.act); });
    });
  }

  function handleAttention(it, act) {
    if (!it) return;
    if (act === 'receive') {
      if (!confirm('确认接收资产「' + it.name + '」？')) return;
      fetchJSON('/api/shipments/' + encodeURIComponent(it.sid) + '/receive', { method: 'POST', body: {} })
        .then(function () { closeModal(); refresh(); })
        .catch(function (e) { alert('接收失败：' + e.message); });
      return;
    }
    if (act === 'fix') {
      if (!confirm('确认将「' + it.name + '」标记为在用？')) return;
      fetchJSON('/api/assets/' + encodeURIComponent(it.code), { method: 'PUT', body: { status: '在用' } })
        .then(function () { closeModal(); refresh(); })
        .catch(function (e) { alert('更新失败：' + e.message); });
      return;
    }
    window.location.href = '/assets';
  }

  function renderRecent(a) {
    var list = a.recent || [];
    $('hvRecentList').innerHTML = list.length
      ? list.map(function (r) {
          return '<div class="hv-timeline-item">' +
            '<div class="hv-timeline-title">' + esc(r.title || r.type || '动态') + '</div>' +
            '<div class="hv-timeline-meta">' + esc(r.time || '') + ' · ' + esc(r.code || '') +
              (r.person ? ' · ' + esc(r.person) : '') + '</div></div>';
        }).join('')
      : '<div class="hv-empty">暂无资产流转记录</div>';
  }

  function renderHero(a) {
    var sc = a.status_counts || {};
    var att = (a.attention || []).length;
    $('hvSummary').textContent = '当前共有 ' + (a.total || 0) + ' 台设备，' +
      (sc['在用'] || 0) + ' 台在用，' + att + ' 项待关注问题，' +
      (summary.ledger_count || 0) + ' 本业务台账。';
    var badges = [
      { cls: 'danger', label: '故障', n: sc['故障'] || 0 },
      { cls: 'warn', label: '维修中', n: sc['维修中'] || 0 },
      { cls: 'info', label: '待接收', n: a.incoming_count || 0 },
      { cls: 'info', label: '待关注', n: att }
    ];
    $('hvAlerts').innerHTML = badges.map(function (b) {
      return '<span class="hv-alert ' + b.cls + '" title="查看待关注问题"><b>' + b.n + '</b>' + b.label + '</span>';
    }).join('');
    Array.prototype.forEach.call($('hvAlerts').children, function (el) {
      el.addEventListener('click', function (e) { e.stopPropagation(); openModal(); });
    });
  }

  function openModal() {
    var list = (summary && summary.assets && summary.assets.attention) || [];
    var body = $('hvModalBody');
    body.innerHTML = list.length
      ? list.slice(0, 20).map(function (it) {
          return '<div class="hv-modal-row"><span class="hv-modal-dot ' + esc(it.level) + '"></span>' +
            '<span><b>' + esc(it.title) + '</b><small>' + esc(it.detail) + '</small></span></div>';
        }).join('') + (list.length > 20 ? '<div class="hv-empty">仅显示前 20 项，共 ' + list.length + ' 项</div>' : '')
      : '<div class="hv-empty">当前没有待关注问题</div>';
    $('hvModal').classList.remove('hidden');
  }
  function closeModal() { $('hvModal').classList.add('hidden'); }

  function refresh() {
    if (view.classList.contains('hidden')) return Promise.resolve();
    return fetchJSON('/api/home/summary').then(function (body) {
      summary = body;
      var a = body.assets || {};
      renderKpis(a); renderCharts(a); renderAttention(a); renderRecent(a); renderHero(a);
    }).catch(function (e) {
      $('hvSummary').textContent = '加载失败：' + e.message;
    });
  }

  function show() {
    view.classList.remove('hidden');
    if (placeholder) placeholder.classList.add('hidden');
    if (editorWrap) editorWrap.classList.add('hidden');
    if (menuHome) menuHome.classList.add('active');
    refresh().then(function () {
      var a = (summary && summary.assets && summary.assets.attention) || [];
      var key = 'ledger_home_alert_' + ((summary && summary.user) || 'user');
      if (a.length && !sessionStorage.getItem(key)) {
        sessionStorage.setItem(key, '1');
        setTimeout(openModal, 500);
      }
    });
  }

  function hide() {
    view.classList.add('hidden');
    if (menuHome) menuHome.classList.remove('active');
    destroyCharts();
    closeModal();
  }

  function bind() {
    if (menuHome) menuHome.addEventListener('click', show);
    $('hvRefresh').addEventListener('click', function () { refresh(); });
    $('hvOpenLedgers').addEventListener('click', function () {
      var head = $('groupLedgersToggle');
      if (head) { head.scrollIntoView({ block: 'nearest' }); head.focus(); }
    });
    $('hvModalClose').addEventListener('click', closeModal);
    $('hvModalLater').addEventListener('click', closeModal);
    document.addEventListener('click', function (e) {
      var modal = $('hvModal');
      if (!modal.classList.contains('hidden') && !modal.contains(e.target)) closeModal();
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeModal(); });
    var mapCanvas = $('hvChartMap');
    if (mapCanvas) {
      mapCanvas.addEventListener('mousemove', function (e) {
        if (!mapState) return;
        var rect = mapCanvas.getBoundingClientRect();
        var x = e.clientX - rect.left, y = e.clientY - rect.top;
        var hit = null;
        for (var i = 0; i < mapState.map.length; i++) {
          if (pointInMap(x, y, mapState.map[i], mapState.xy)) { hit = mapState.map[i]; break; }
        }
        mapState.paint(hit ? hit.name : null);
        var tip = mapState.tip;
        if (hit) {
          var n = mapState.counts[hit.name] || 0;
          tip.innerHTML = '<b>' + esc(hit.name) + '</b><span>' + (n ? n + ' 台设备' : '暂无设备') + '</span>';
          tip.classList.remove('hidden');
          var wrap = mapCanvas.parentElement.getBoundingClientRect();
          tip.style.left = Math.min(Math.max(8, e.clientX - wrap.left + 14), wrap.width - 120) + 'px';
          tip.style.top = Math.max(8, e.clientY - wrap.top - 48) + 'px';
        } else {
          tip.classList.add('hidden');
        }
      });
      mapCanvas.addEventListener('mouseleave', function () {
        if (!mapState) return;
        mapState.paint(null);
        mapState.tip.classList.add('hidden');
      });
    }
  }

  function init() {
    view = $('homeView');
    placeholder = $('placeholder');
    editorWrap = $('editorWrap');
    menuHome = $('menuHome');
    if (!view) return;
    bind();
    show();
    setInterval(refresh, 60000);
    var mapTimer = null;
    window.addEventListener('resize', function () {
      clearTimeout(mapTimer);
      mapTimer = setTimeout(function () {
        if (!view.classList.contains('hidden') && summary && summary.assets) {
          drawMap(summary.assets.province_counts || []);
        }
      }, 150);
    });
  }

  window.HomeView = { show: show, hide: hide, refresh: refresh };
  document.addEventListener('DOMContentLoaded', init);
})();
