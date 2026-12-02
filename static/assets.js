/* assets.js —— 资产管理（真实后端：Asset.db + /api/assets*） */
(function () {
  'use strict';
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function lsGet(k, fallback) {
    try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : fallback; }
    catch (e) { return fallback; }
  }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  var LS_COLS = 'asset_demo_colcfg_v1';
  var CSRF = (typeof window.CSRF !== 'undefined') ? window.CSRF : '';
  var USER = (typeof CURRENT_USER !== 'undefined') ? CURRENT_USER : '';
  var ORG = (typeof CURRENT_ORG !== 'undefined' && CURRENT_ORG) ? CURRENT_ORG : '';
  var IS_ADMIN = !!(typeof CAN_MANAGE_USERS !== 'undefined' && CAN_MANAGE_USERS);
  var IS_SUPER = !!(typeof IS_SUPER_ADMIN !== 'undefined' && IS_SUPER_ADMIN);

  /* 统一 API 封装（沿用 editor-core.js 的约定） */
  async function api(url, options) {
    options = options || {};
    var headers = options.headers || {};
    if (options.body && !(options.body instanceof FormData)) headers['Content-Type'] = 'application/json';
    if (CSRF) headers['X-CSRF-Token'] = CSRF;
    var res = await fetch(url, { method: options.method || 'GET', headers: headers,
      body: options.body ? (options.body instanceof FormData ? options.body : JSON.stringify(options.body)) : undefined,
      credentials: 'same-origin' });
    var data;
    try { data = await res.json(); } catch (e) { data = { msg: '响应解析失败' }; }
    if (res.status === 401) { location.href = '/'; throw new Error('未登录'); }
    if (!res.ok) { var err = new Error(data.msg || ('请求失败 ' + res.status)); err.status = res.status; err.data = data; throw err; }
    return data;
  }

  /* 服务端数据镜像 */
  var myAssets = [], shipments = [], ORG_TREE = [], ORG_OPTIONS = [], CURRENT_ORG_ID = null;
  var PEOPLE = [], ASSET_COLUMNS = [], LOCATION_OPTIONS = { room: [], cabinet: [], status: [], type: [] }, FIELD_CONFIGS = {};
  var VENDORS = [], MODELS = [], modelPickerTarget = '';
  /* 二维码标签：待打印资产、是否已绑定目标、预览图片 Blob URL 缓存 */
  var qrTargets = [], qrBound = false, qrPreviewUrls = [];

  async function bootstrap() {
    var d = await api('/api/assets/bootstrap');
    USER = d.user || USER;
    myAssets = (d.assets || []).map(function (a) {
      a.user = a.owner;
      a.inType = a.in_type || a.inType;
      a.locValues = a.locValues || {};
      return a;
    });
    shipments = (d.incoming || []).concat(d.outgoing || []).map(function (s) {
      return {
        id: s.id, code: s.code, name: s.name, type: s.type, model: s.model || '',
        serialNo: s.serial_no || '',
        fromUser: s.from_user, fromOrg: s.from_org, fromOperator: s.from_operator,
        toUser: s.to_user, toOrg: s.to_org, date: s.date, note: s.note,
        status: s.status, customValues: s.customValues || {}, receivedBy: s.received_by,
        attachments: []
      };
    });
    ORG_TREE = d.orgs || [];
    ORG_OPTIONS = d.org_options || [];
    CURRENT_ORG_ID = d.org || null;
    IS_SUPER = !!(d.is_super || IS_SUPER);
    ASSET_COLUMNS = d.columns || [];
    LOCATION_OPTIONS = d.location_options || { room: [], cabinet: [] };
    FIELD_CONFIGS = d.field_configs || {};
    VENDORS = d.vendors || VENDORS;
    MODELS = d.models || MODELS;
    syncCustomCols();
    fillOrgSelects(CURRENT_ORG_ID);
    fillLocationSelects();
    renderAllModelPickers();
    PEOPLE = [{ name: USER, org: d.org_name || ORG, org_id: d.org,
      region_name: d.region_name || '', address: d.address || '',
      province: d.province || '', city: d.city || '', district: d.district || '', self: true }];
    (d.people || []).forEach(function (u) {
      PEOPLE.push({ name: u.username, org: u.org || '', org_id: u.org_id || null,
        region_name: u.region_name || '', address: u.address || '',
        province: u.province || '', city: u.city || '', district: u.district || '' });
    });
    if (!CABLE.loaded) { try { await loadCabling(); } catch (e) {} }
    return d;
  }
  /* ---------- 位置与字段属性控件 ---------- */
  function locOptionsHtml(kind, selected, withEmpty) {
    var list = LOCATION_OPTIONS[kind] || [];
    var kindName = kind === 'room' ? '机房' : (kind === 'cabinet' ? '机柜' : (kind === 'status' ? '设备状态' : '资产类型'));
    var html = withEmpty ? '<option value="">（请选择' + kindName + '）</option>' : '';
    list.forEach(function (o) {
      html += '<option value="' + esc(o.value) + '"' + (selected === o.value ? ' selected' : '') + '>' +
        esc(o.value) + (o.owner === '' ? '（全局）' : '') + '</option>';
    });
    if (selected && !list.some(function (o) { return o.value === selected; })) {
      html += '<option value="' + esc(selected) + '" selected>' + esc(selected) + '（历史值）</option>';
    }
    return html;
  }
  function uOptionsHtml(selected) {
    var sel = String(selected || '').split(/[,，]/).map(function (x) { return x.trim(); }).filter(Boolean);
    var html = '';
    for (var i = 1; i <= 60; i++) {
      var v = i + 'U';
      html += '<option value="' + v + '"' + (sel.indexOf(v) >= 0 ? ' selected' : '') + '>' + v + '</option>';
    }
    return html;
  }
  function fillLocationSelects() {
    ['inPurRoom', 'inRecRoom'].forEach(function (id) {
      var el = $(id); if (el) el.innerHTML = locOptionsHtml('room', '', true);
    });
    ['inPurCabinet', 'inRecCabinet'].forEach(function (id) {
      var el = $(id); if (el) el.innerHTML = locOptionsHtml('cabinet', '', true);
    });
    ['inPurU', 'inRecU'].forEach(function (id) {
      var el = $(id); if (el) el.innerHTML = uOptionsHtml('');
    });
    ['inPurStatus', 'inRecStatus'].forEach(function (id) {
      var el = $(id); if (el) el.innerHTML = locOptionsHtml('status', '在用', true);
    });
    var inPurType = $('inPurType');
    if (inPurType) inPurType.innerHTML = locOptionsHtml('type', '', true);
    var editStatus = document.querySelector('#editFields [data-edit="status"]');
    if (editStatus) editStatus.innerHTML = locOptionsHtml('status', editStatus.value, true);
    var editType = document.querySelector('#editFields [data-edit="type"]');
    if (editType) editType.innerHTML = locOptionsHtml('type', editType.value, true);
  }
  function fieldCfg(name) {
    return FIELD_CONFIGS[name] || { dropdown: 1, required: 0, enabled: 1, options: [] };
  }
  function fieldEnabled(name) { return !!fieldCfg(name).enabled; }
  function fieldDropdown(name) { return !!fieldCfg(name).dropdown; }
  function fieldRequired(name) { return !!fieldCfg(name).required; }
  function getMultiValues(el) {
    if (!el) return '';
    return Array.prototype.slice.call(el.selectedOptions || [])
      .map(function (o) { return o.value; }).join(',');
  }
  function setMultiValues(el, val) {
    if (!el) return;
    var arr = String(val || '').split(/[,，]/).map(function (x) { return x.trim(); });
    Array.prototype.slice.call(el.options).forEach(function (o) { o.selected = arr.indexOf(o.value) >= 0; });
  }
  function locationFieldHtml(label, key, value, kind) {
    var cfg = fieldCfg(key);
    if (!cfg.enabled) return '';
    var star = cfg.required ? ' *' : '';
    var gear = (key === 'room' || key === 'cabinet' || key === 'status' || key === 'type')
      ? ' <button type="button" class="lnk" data-loc-cfg="' + key +
        '" style="border:0;background:transparent;color:var(--a-primary);cursor:pointer;font-size:11px;">配置</button>'
      : '';
    if (cfg.dropdown) {
      if (key === 'u_count') {
        return '<div class="fld"><label>' + esc(label) + star + '（按住 Ctrl 可多选）</label>' +
          '<select multiple size="6" data-edit="' + key + '">' + uOptionsHtml(value) + '</select></div>';
      }
      return '<div class="fld"><label>' + esc(label) + star + gear + '</label>' +
        '<select data-edit="' + key + '">' + locOptionsHtml(kind, value, true) + '</select></div>';
    }
    return '<div class="fld"><label>' + esc(label + star) + '</label>' +
      '<input type="text" data-edit="' + key + '" value="' + esc(value || '') + '"></div>';
  }

  /* ---------- 所属组织选择器（可选组织及下级，显示完整路径） ---------- */
  function orgOptionHtml(selectedId) {
    var html = '<option value="">（不指定组织）</option>';
    ORG_TREE.forEach(function (o) {
      if (ORG_OPTIONS.indexOf(o.id) < 0) return;
      html += '<option value="' + o.id + '"' + (Number(selectedId) === Number(o.id) ? ' selected' : '') +
        '>' + esc(o.path || o.name) + '</option>';
    });
    return html;
  }
  function renderOrgSelect(el, selectedId) {
    if (el) el.innerHTML = orgOptionHtml(selectedId);
  }
  function fillOrgSelects(defaultId) {
    renderOrgSelect($('inPurOrg'), defaultId);
    renderOrgSelect($('inRecOrg'), defaultId);
  }
  function orgIdOfAsset(asset) {
    if (!asset) return '';
    if (asset.org_id) return asset.org_id;
    if (!asset.org) return '';
    var found = ORG_TREE.filter(function (o) { return o.path === asset.org || o.name === asset.org; })[0];
    return found ? found.id : '';
  }

  /* ---------- 厂商 / 型号选择器（两级结构，可搜索、可新增） ---------- */
  var MODEL_PICKERS = {};
  function modelIdOfAsset(asset) {
    if (!asset) return '';
    if (asset.model_id) return asset.model_id;
    if (!asset.model) return '';
    var hit = MODELS.filter(function (m) { return m.name === asset.model; })[0];
    return hit ? hit.id : '';
  }
  function modelPickerHtml(prefix, selectedId, withEmpty) {
    var vp = prefix + 'Vendor', sp = prefix + 'ModelSel', xp = prefix + 'ModelSearch';
    var vendorOpts = '<option value="">全部厂商</option>' + VENDORS.map(function (v) {
      return '<option value="' + v.id + '">' + esc(v.name) + '</option>';
    }).join('');
    return '<div class="mp" data-mp="' + prefix + '">' +
      '<div class="mp-line"><select data-mp-vendor>' + vendorOpts + '</select>' +
      '<input type="text" data-mp-search placeholder="搜索型号 / 厂商..." autocomplete="off">' +
      '<button type="button" data-mp-add title="新增型号">＋</button></div>' +
      '<select data-mp-model>' + modelOptionsHtml('', selectedId, withEmpty) + '</select>' +
      '</div>';
  }
  function modelOptionsHtml(vendorId, selectedId, withEmpty) {
    var kw = String(arguments[3] || '').trim().toLowerCase();
    var html = withEmpty ? '<option value="">（不指定型号）</option>' : '';
    MODELS.forEach(function (m) {
      if (vendorId && String(m.vendor_id) !== String(vendorId)) return;
      var label = m.vendor_name + ' / ' + m.name;
      if (kw && label.toLowerCase().indexOf(kw) < 0) return;
      html += '<option value="' + m.id + '" data-name="' + esc(m.name) + '"' +
        (String(m.id) === String(selectedId) ? ' selected' : '') + '>' + esc(label) + '</option>';
    });
    return html || '<option value="">（无可型号，点 ＋ 新增）</option>';
  }
  function bindModelPicker(prefix, onChange, hostId) {
    var host = $(hostId || prefix + 'Box');
    if (!host) return;
    MODEL_PICKERS[prefix] = { host: host, onChange: onChange || function () {} };
    host.innerHTML = modelPickerHtml(prefix, '', true);
    var root = host.querySelector('[data-mp]');
    var vs = root.querySelector('[data-mp-vendor]');
    var ms = root.querySelector('[data-mp-model]');
    var se = root.querySelector('[data-mp-search]');
    function refresh() {
      var prev = ms.value;
      ms.innerHTML = modelOptionsHtml(vs.value, prev, true, se.value);
      if (!ms.options.length) ms.innerHTML = '<option value="">（无可型号，点 ＋ 新增）</option>';
    }
    vs.addEventListener('change', refresh);
    se.addEventListener('input', refresh);
    se.addEventListener('search', refresh);
    ms.addEventListener('change', function () { MODEL_PICKERS[prefix].onChange(); });
    root.querySelector('[data-mp-add]').addEventListener('click', function () {
      modelPickerTarget = prefix;
      openModelAddModal();
    });
  }
  function getModelPicker(prefix) {
    var p = MODEL_PICKERS[prefix];
    if (!p || !p.host) return { id: '', name: '' };
    var sel = p.host.querySelector('[data-mp-model]');
    var opt = sel && sel.options[sel.selectedIndex];
    return { id: opt ? opt.value : '', name: opt ? (opt.dataset.name || '') : '' };
  }
  function setModelPicker(prefix, modelId) {
    var p = MODEL_PICKERS[prefix];
    if (!p || !p.host) return;
    var sel = p.host.querySelector('[data-mp-model]');
    if (!sel) return;
    if (modelId && !sel.querySelector('option[value="' + modelId + '"]')) {
      var m = MODELS.filter(function (x) { return String(x.id) === String(modelId); })[0];
      if (m) {
        p.host.querySelector('[data-mp-vendor]').value = '';
        p.host.querySelector('[data-mp-search]').value = '';
        sel.innerHTML = modelOptionsHtml('', modelId, true, '');
      }
    }
    sel.value = modelId ? String(modelId) : '';
  }
  function renderAllModelPickers() {
    Object.keys(MODEL_PICKERS).forEach(function (k) { setModelPicker(k, getModelPicker(k).id); });
  }
  function openModelAddModal() {
    $('maVendor').innerHTML = '<option value="">（使用新厂商名称）</option>' + VENDORS.map(function (v) {
      return '<option value="' + v.id + '">' + esc(v.name) + '</option>';
    }).join('');
    $('maNewVendor').value = ''; $('maName').value = '';
    $('modelAddModal').classList.add('show');
  }
  async function submitModelAdd() {
    var name = $('maName').value.trim();
    if (!name) { alert('请填写型号名称'); return; }
    var vendor = $('maNewVendor').value.trim() || $('maVendor').value;
    try {
      var d = await api('/api/models', { method: 'POST', body: { vendor: vendor, name: name } });
      $('modelAddModal').classList.remove('show');
      var boot = await api('/api/assets/bootstrap');
      VENDORS = boot.vendors || VENDORS; MODELS = boot.models || MODELS;
      renderAllModelPickers();
      if (modelPickerTarget) setModelPicker(modelPickerTarget, d.id);
      alert('型号已添加：' + name);
    } catch (e) { alert('添加失败：' + e.message); }
  }
  /* ---------- 接收方树形选择器（组织树 + 搜索） ---------- */
  var userPickers = {};
  function orgNameById(id) {
    for (var i = 0; i < ORG_TREE.length; i++) if (ORG_TREE[i].id === id) return ORG_TREE[i].name;
    return '';
  }
  function renderUserTree(key) {
    var p = userPickers[key];
    if (!p) return;
    var q = $(p.searchId).value.trim().toLowerCase();
    var matched = PEOPLE.filter(function (u) {
      if (u.name === simUser) return false;
      if (!q) return true;
      return (u.name || '').toLowerCase().indexOf(q) >= 0 ||
             (u.org || orgNameById(u.org_id) || '').toLowerCase().indexOf(q) >= 0;
    });
    var byOrg = {};
    var noOrg = [];
    matched.forEach(function (u) {
      if (u.org_id == null) { noOrg.push(u); return; }
      if (!byOrg[u.org_id]) byOrg[u.org_id] = [];
      byOrg[u.org_id].push(u);
    });
    var usedOrgs = {};
    var html = '';
    function orgBranch(o, depth) {
      var kids = ORG_TREE.filter(function (c) { return c.parent_id === o.id; });
      var own = byOrg[o.id] || [];
      var sub = kids.map(function (c) { return orgBranch(c, depth + 1); }).join('');
      if (!q && !own.length && !sub) return '';
      usedOrgs[o.id] = true;
      var collapsed = p.collapsed[o.id] && !q;
      var lines = '<div class="tup-node"><div class="tup-org" data-org="' + o.id + '">' +
        '<span class="tup-caret">' + (collapsed ? '▸' : '▾') + '</span>' + esc(o.name) +
        '<span class="tup-cnt">' + own.length + ' 人</span></div>';
      if (!collapsed) {
        lines += own.map(function (u) { return userRow(u, key); }).join('');
        if (sub) lines += '<div class="tup-children">' + sub + '</div>';
      }
      return lines + '</div>';
    }
    ORG_TREE.filter(function (o) { return o.parent_id == null; }).forEach(function (o) { html += orgBranch(o, 0); });
    // 搜索命中但不在已渲染组织里的（层级异常），以及无组织用户
    Object.keys(byOrg).forEach(function (oid) {
      if (!usedOrgs[oid]) html += '<div class="tup-node"><div class="tup-org"><span class="tup-caret">·</span>' +
        esc(orgNameById(Number(oid)) || '其他组织') + '<span class="tup-cnt">' + byOrg[oid].length + ' 人</span></div>' +
        byOrg[oid].map(function (u) { return userRow(u, key); }).join('') + '</div>';
    });
    if (noOrg.length) {
      html += '<div class="tup-node"><div class="tup-org"><span class="tup-caret">·</span>未分配组织' +
        '<span class="tup-cnt">' + noOrg.length + ' 人</span></div>' +
        noOrg.map(function (u) { return userRow(u, key); }).join('') + '</div>';
    }
    $(p.treeId).innerHTML = html || '<div class="tup-none">没有匹配的用户</div>';
    Array.prototype.forEach.call($(p.treeId).querySelectorAll('[data-user]'), function (btn) {
      btn.addEventListener('click', function () { pickUser(key, btn.dataset.user); });
    });
    Array.prototype.forEach.call($(p.treeId).querySelectorAll('[data-org]'), function (el) {
      el.addEventListener('click', function () {
        var id = Number(el.dataset.org);
        p.collapsed[id] = !p.collapsed[id];
        renderUserTree(key);
      });
    });
  }
  function userRow(u, key) {
    var p = userPickers[key];
    var selected = p && $(p.hiddenId) && $(p.hiddenId).value === u.name;
    return '<button type="button" class="tup-user' + (selected ? ' sel' : '') + '" data-user="' + esc(u.name) + '">' +
      '<span>👤</span>' + esc(u.name) +
      '<span class="tup-role">' + esc(u.org || '未分配组织') + '</span></button>';
  }
  function pickUser(key, username) {
    var p = userPickers[key];
    if (!p) return;
    var person = null;
    PEOPLE.forEach(function (u) { if (u.name === username) person = u; });
    $(p.hiddenId).value = username;
    $(p.btnId).textContent = username + (person && person.org ? ' · ' + person.org : '');
    $(p.panelId).classList.add('hidden');
    $(p.wrapId).classList.remove('open');
    $(p.hiddenId).dispatchEvent(new Event('change'));
  }
  function initUserPicker(key, wrapId, btnId, hiddenId, panelId, searchId, treeId) {
    userPickers[key] = { wrapId: wrapId, btnId: btnId, hiddenId: hiddenId,
      panelId: panelId, searchId: searchId, treeId: treeId, collapsed: {} };
    $(btnId).addEventListener('click', function (e) {
      e.stopPropagation();
      var panel = $(panelId);
      var willOpen = panel.classList.contains('hidden');
      Object.keys(userPickers).forEach(function (k) {
        $(userPickers[k].panelId).classList.add('hidden');
        $(userPickers[k].wrapId).classList.remove('open');
      });
      if (willOpen) {
        panel.classList.remove('hidden');
        $(wrapId).classList.add('open');
        $(searchId).value = '';
        renderUserTree(key);
        $(searchId).focus();
      }
    });
    $(searchId).addEventListener('click', function (e) { e.stopPropagation(); });
    $(searchId).addEventListener('input', function () { renderUserTree(key); });
    $(panelId).addEventListener('click', function (e) { e.stopPropagation(); });
  }
  function resetUserPicker(key, placeholder) {
    var p = userPickers[key];
    if (!p) return;
    $(p.hiddenId).value = '';
    $(p.btnId).textContent = placeholder;
    $(p.panelId).classList.add('hidden');
    $(p.wrapId).classList.remove('open');
  }
  function personOf(name) {
    for (var i = 0; i < PEOPLE.length; i++) if (PEOPLE[i].name === name) return PEOPLE[i];
    return {};
  }
  function orgOf(name) { return personOf(name).org || ''; }
  function isMine(a) { return a && (a.owner || a.user) === simUser; }
  function assetsOf(u) { return u === simUser ? myAssets.slice() : myAssets.filter(function (a) { return (a.owner || a.user) === u; }); }
  function myOwnAssets() { return myAssets.filter(isMine); }
  function pendingFor(u) { return shipments.filter(function (s) { return (s.toUser || s.to_user) === u && s.status === 'pending'; }); }
  function sentBy(u) { return shipments.filter(function (s) { return (s.fromUser || s.from_user) === u; }); }
  var simUser = USER; // 保留变量名以兼容 UI 代码，但不再可切换

  function uid() {
    var s = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    var out = 'ASSET-';
    for (var i = 0; i < 10; i++) out += s.charAt(Math.floor(Math.random() * s.length));
    return out;
  }
  function nowDate() {
    var d = new Date();
    function p(n) { return n < 10 ? '0' + n : '' + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function nowFull() {
    var d = new Date();
    function p(n) { return n < 10 ? '0' + n : '' + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
      ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  /* 生命周期事件：时间 / 地点 / 来自谁 / 给谁 / 经办人 / 备注 */
  function lifeEvent(type, title, opt) {
    opt = opt || {};
    return {
      ts: Date.now(), type: type, title: title, time: opt.time || nowFull(),
      place: opt.place || '—', from: opt.from || '', to: opt.to || '',
      person: opt.person || simUser, note: opt.note || '',
      changes: opt.changes || null
    };
  }

  /* ---------- 展示列配置 ---------- */
  var BASE_COLS = ['资产唯一编码', '所属组织', '所属用户', '省份', '城市', '区县', '详细地址',
                   '资产名称', '资产类型', '型号', '序列号', '接口信息',
                   '入库类型', '设备状态', '机房', '机柜', '所占U数', '经办人', '供应商', '来源', '入库日期', '附件'];
  var ALL_COLS = BASE_COLS.slice();
  var DEFAULT_COLS = ['资产唯一编码', '所属组织', '所属用户', '省份', '城市', '区县', '详细地址',
                      '资产名称', '型号', '序列号', '接口信息', '入库类型', '设备状态', '机房', '机柜', '所占U数'];
  var ASSET_STATUS_OPTIONS = ['在用', '闲置', '堪用', '维修中', '故障', '报废'];
  function syncCustomCols() {
    ALL_COLS = BASE_COLS.slice();
    ASSET_COLUMNS.forEach(function (c) { if (ALL_COLS.indexOf(c.name) < 0) ALL_COLS.push(c.name); });
    if (state && Array.isArray(state.cols)) {
      state.cols = state.cols.filter(function (c) { return ALL_COLS.indexOf(c) >= 0; });
    }
  }
  var savedCols = lsGet(LS_COLS, null);
  var state = {
    view: 'my', cols: (function () {
      var c = Array.isArray(savedCols) ? savedCols.slice() : DEFAULT_COLS.slice();
      if (c.indexOf('设备状态') < 0) c.push('设备状态');
      if (c.indexOf('序列号') < 0) c.push('序列号');
      return c;
    })(),
    page: 1, pageSize: 10, preview: 'row', current: null, addedThisSession: 0, addedByUser: {},
    selected: {},  // 勾选的资产编码（按资产唯一编码去重）
    filters: {}    // 列筛选：{ 列名: {mode, op, value, from, to, values} }
  };
  function saveCols() { lsSet(LS_COLS, state.cols); }

  /* 示例台账数据（结构与我的资产台账一致，仅供切换查看，不写入） */
  function demoLedgerRows(key) {
    var prefix = key === 'inventory' ? 'INV' : 'INS';
    var types = ['服务器', '交换机', '路由器', '存储'];
    var out = [];
    for (var i = 0; i < 60; i++) {
      out.push({
        code: prefix + '-' + String(i + 1).padStart(4, '0'),
        org: ['华东分公司', '华北分公司', '总部'][i % 3],
        user: ['张伟', '李娜', '王强'][i % 3],
        name: types[i % types.length] + '-' + (i + 1),
        type: types[i % types.length],
        inType: '采购入库', room: ['A机房', '核心机房'][i % 2], cabinet: ['01柜', '08柜'][i % 2], u_count: '',
        operator: '系统', source: '示例供应商', date: '2026-01-15',
        files: [], locValues: {}, addedAt: 0
      });
    }
    return out;
  }
  function isLedgerView() { return /^\d+$/.test(String(state.view)); }
  function ledgerRowsToObjects(data) {
    var head = (data || [])[0] || [];
    return (data || []).slice(1).map(function (row, i) {
      var o = { _ledger: true, _rowIndex: i + 1, code: row[0] || ('row-' + (i + 1)) };
      head.forEach(function (h, j) { o[h] = row[j] != null ? row[j] : ''; });
      return o;
    });
  }
  function displayCols() {
    if (isLedgerView() && currentLedgerData) {
      var head = (currentLedgerData.data || [])[0] || [];
      return head.slice(1);  // 跳过内部 __uuid__ 列
    }
    return state.cols;
  }
  function displayCellValue(r, col) {
    if (r && r._ledger) return (r[col] == null || r[col] === '') ? '—' : r[col];
    return cellValue(r, col);
  }
  function currentRows() {
    var rows;
    if (state.view === 'my') rows = assetsOf(simUser);
    else if (isLedgerView() && currentLedgerData) rows = ledgerRowsToObjects(currentLedgerData.data);
    else rows = demoLedgerRows(state.view);
    return applyFilters(rows);
  }

  /* ---------- 按列筛选 ---------- */
  function columnType(col) {
    if (col === '入库日期') return 'date';
    // 有限枚举值列：像表格一样按值勾选筛选
    var enumCols = ['资产类型', '所属组织', '所属用户', '入库类型', '设备状态', '机房', '机柜', '经办人'];
    ASSET_COLUMNS.forEach(function (c) { if (c.type === 'select') enumCols.push(c.name); });
    if (enumCols.indexOf(col) >= 0) return 'select';
    if (col === '附件') return 'text';
    return 'text';
  }
  function columnLabel(col) { return col; }

  function applyFilters(rows) {
    var keys = Object.keys(state.filters);
    if (!keys.length) return rows;
    return rows.filter(function (r) {
      for (var i = 0; i < keys.length; i++) {
        if (!matchFilter(r, keys[i], state.filters[keys[i]])) return false;
      }
      return true;
    });
  }
  function matchFilter(r, col, f) {
    var raw = displayCellValue(r, col);
    var v = String(raw == null ? '' : raw);
    var isEmpty = v === '' || v === '—';
    if (f.mode === 'set') {
      if (!f.values || !f.values.length) return true;
      return f.values.indexOf(v) >= 0;
    }
    if (f.op === 'empty') return isEmpty;
    if (f.op === 'notempty') return !isEmpty;
    if (f.mode === 'range') {
      var from = f.from || '', to = f.to || '';
      if (!from && !to) return true;
      if (isEmpty) return false;
      if (columnType(col) === 'number') {
        var num = Number(v);
        if (from && !(num >= Number(from))) return false;
        if (to && !(num <= Number(to))) return false;
        return true;
      }
      // 日期按字符串比较（YYYY-MM-DD 可直接字典序比较）
      if (from && v < from) return false;
      if (to && v > to) return false;
      return true;
    }
    var needle = String(f.value || '');
    if (!needle) return true;
    switch (f.op) {
      case 'eq': return v === needle;
      case 'neq': return v !== needle;
      case 'start': return v.indexOf(needle) === 0;
      case 'end': return v.slice(-needle.length) === needle;
      case 'notcontains': return v.indexOf(needle) < 0;
      case 'contains':
      default: return v.indexOf(needle) >= 0;
    }
  }

  function updateBadges() {
    var n = pendingFor(simUser).length;
    [['pendingBadge'], ['pendingTabBadge']].forEach(function (p) {
      var el = $(p[0]);
      if (!el) return;
      el.textContent = n;
      el.classList.toggle('hidden', n === 0);
    });
    var sum = $('pendingSummary');
    if (sum) sum.textContent = n
      ? ('你有 ' + n + ' 张待接收单，来源由对方出库时生成，接收时自动带出。')
      : '采购入库随机生成编码；接收调拨来自他人出库，来源自动带出。';
  }

  function renderMyLedgerCard() {
    $('mlName').textContent = simUser + '的资产台账';
    $('mlCount').textContent = assetsOf(simUser).length;
    $('mlAdded').textContent = state.addedByUser[simUser] || 0;
    updateBadges();
  }

  /* ---------- 筛选面板 ---------- */
  var filterCol = null;
  var TEXT_OPS = [
    ['contains', '包含'], ['notcontains', '不包含'], ['eq', '等于'],
    ['neq', '不等于'], ['start', '开头是'], ['end', '结尾是'],
    ['empty', '为空'], ['notempty', '不为空']
  ];

  function openFilterPanel(col, btn) {
    filterCol = col;
    var panel = $('filterPanel');
    var type = columnType(col);
    var cur = state.filters[col] || {};
    $('fpTitle').textContent = '筛选 · ' + columnLabel(col);
    var body = $('fpBody');
    var html = '';

    if (type === 'select') {
      // 值多选：收集该列所有唯一值（基于未筛选的当前台账）
      var base = state.view === 'my' ? assetsOf(simUser) : demoLedgerRows(state.view);
      var vals = {};
      base.forEach(function (r) {
        var v = displayCellValue(r, col);
        if (v && v !== '—') vals[v] = true;
      });
      var keys = Object.keys(vals).sort();
      var picked = cur.mode === 'set' ? (cur.values || []) : [];
      html += '<div class="fp-values">' + (keys.length
        ? keys.map(function (v) {
            return '<label><input type="checkbox" data-fp-value="' + esc(v) + '"' +
              (picked.indexOf(v) >= 0 ? ' checked' : '') + '> ' + esc(v) + '</label>';
          }).join('')
        : '<span class="hint">该列暂无可选值</span>') + '</div>';
    } else if (type === 'date' || type === 'number') {
      var ftype = type === 'date' ? 'date' : 'number';
      html += '<div class="fld"><label>起始' + (type === 'date' ? '日期' : '值') + '</label>' +
        '<input type="' + ftype + '" id="fpFrom" value="' + esc(cur.from || '') + '"></div>';
      html += '<div class="fld"><label>结束' + (type === 'date' ? '日期' : '值') + '</label>' +
        '<input type="' + ftype + '" id="fpTo" value="' + esc(cur.to || '') + '"></div>';
    } else {
      var ops = TEXT_OPS;
      var op = cur.op || 'contains';
      html += '<div class="fld"><label>条件</label><select id="fpOp">' +
        ops.map(function (o) {
          return '<option value="' + o[0] + '"' + (o[0] === op ? ' selected' : '') + '>' + o[1] + '</option>';
        }).join('') + '</select></div>';
      html += '<div class="fld"><label>值</label><input type="text" id="fpValue" value="' +
        esc(cur.value || '') + '" placeholder="输入筛选内容"></div>';
    }
    body.innerHTML = html;

    var rect = btn.getBoundingClientRect();
    panel.classList.remove('hidden');
    panel.style.left = Math.min(rect.left, window.innerWidth - 270) + 'px';
    panel.style.top = (rect.bottom + 4) + 'px';
  }
  function closeFilterPanel() { $('filterPanel').classList.add('hidden'); filterCol = null; }

  function applyFilterFromPanel() {
    if (!filterCol) return;
    var type = columnType(filterCol);
    var cond;
    if (type === 'select') {
      var vals = [];
      Array.prototype.forEach.call($('fpBody').querySelectorAll('[data-fp-value]'), function (cb) {
        if (cb.checked) vals.push(cb.dataset.fpValue);
      });
      cond = { mode: 'set', values: vals };
    } else if (type === 'date' || type === 'number') {
      cond = { mode: 'range', from: $('fpFrom').value.trim(), to: $('fpTo').value.trim() };
    } else {
      cond = { mode: 'text', op: $('fpOp').value, value: $('fpValue').value.trim() };
    }
    var active = (cond.mode === 'set' && cond.values.length) ||
      (cond.mode === 'range' && (cond.from || cond.to)) ||
      (cond.mode === 'text' && (cond.value || cond.op === 'empty' || cond.op === 'notempty'));
    if (active) state.filters[filterCol] = cond;
    else delete state.filters[filterCol];
    state.page = 1;
    state.selected = {};
    closeFilterPanel();
    renderTable();
  }
  function resetColumnFilter() {
    if (!filterCol) return;
    delete state.filters[filterCol];
    state.page = 1;
    closeFilterPanel();
    renderTable();
  }
  function clearAllFilters() {
    state.filters = {};
    state.page = 1;
    state.selected = {};
    closeFilterPanel();
    renderTable();
  }

  /* ---------- 资产列表勾选 ---------- */
  function canOperate() { return state.view === 'my'; }
  function selectedCodes() {
    // 可见范围内的资产都可勾选（批量修改对所有用户开放），剔除已不存在的编码
    var valid = {};
    assetsOf(simUser).forEach(function (a) { if (state.selected[a.code]) valid[a.code] = true; });
    state.selected = valid;
    return Object.keys(valid);
  }
  function selectedOwnCodes() {
    var all = selectedCodes();
    return myOwnAssets().filter(function (a) { return all.indexOf(a.code) >= 0; })
      .map(function (a) { return a.code; });
  }
  function isSelected(code) { return !!state.selected[code]; }
  function clearSelection() { state.selected = {}; renderTable(); }
  function updateBatchBar() {
    var bar = $('assetBatchBar');
    if (!bar) return;
    var codes = selectedCodes();
    bar.classList.toggle('hidden', !codes.length);
    $('assetSelCount').textContent = codes.length;
  }
  function toggleSelect(code, checked) {
    if (checked) state.selected[code] = true;
    else delete state.selected[code];
    renderTable();
  }
  function toggleSelectAll(checked) {
    var rows = currentRows();
    var start = (state.page - 1) * state.pageSize;
    rows.slice(start, start + state.pageSize).forEach(function (r) {
      if (checked) state.selected[r.code] = true;
      else delete state.selected[r.code];
    });
    renderTable();
  }

  function renderColCfg() {
    var host = $('colCfg');
    var hint = host.querySelector('.hint');
    host.innerHTML = '';
    if (hint) {
      hint.textContent = '勾选需要展示的列；自定义字段仅自己可增删（超管可见全部）：';
      host.appendChild(hint);
    }
    ALL_COLS.forEach(function (c) {
      var label = document.createElement('label');
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = state.cols.indexOf(c) >= 0;
      cb.addEventListener('change', function () {
        if (cb.checked && state.cols.indexOf(c) < 0) state.cols.push(c);
        if (!cb.checked) state.cols = state.cols.filter(function (x) { return x !== c; });
        saveCols(); renderTable();
      });
      label.appendChild(cb);
      label.appendChild(document.createTextNode(c));
      var col = ASSET_COLUMNS.filter(function (x) { return x.name === c; })[0];
      if (col) {
        if (IS_SUPER && col.created_by && col.created_by !== USER) {
          var owner = document.createElement('span');
          owner.className = 'hint';
          owner.style.marginLeft = '6px';
          owner.textContent = '（' + col.created_by + '）';
          label.appendChild(owner);
        } else if (!IS_SUPER && col.created_by && col.created_by !== USER) {
          var globalTag = document.createElement('span');
          globalTag.className = 'hint';
          globalTag.style.marginLeft = '6px';
          globalTag.textContent = '（全局）';
          label.appendChild(globalTag);
        }
        if (IS_SUPER || col.created_by === USER) {
          var del = document.createElement('button');
          del.className = 'btn sm danger'; del.textContent = '删除';
          del.style.marginLeft = '8px';
          del.addEventListener('click', async function () {
            if (!confirm('删除列「' + c + '」？资产中已填写的值会保留。')) return;
            try {
              await api('/api/assets/columns/' + col.id, { method: 'DELETE' });
              await bootstrap(); renderColCfg(); renderTable(); alert('已删除列');
            } catch (e) { alert('删除失败：' + e.message); }
          });
          label.appendChild(del);
        }
      }
      host.appendChild(label);
    });
    var box = document.createElement('div');
    box.style.cssText = 'width:100%;display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px;padding-top:10px;border-top:1px dashed var(--a-border);';
    box.innerHTML = '<b style="font-size:12px;">新增自定义列（仅自己可见）：</b>' +
      '<input class="bp-input" id="newColName" placeholder="列名" style="width:130px;">' +
      '<select class="bp-input" id="newColType" style="width:100px;">' +
        '<option value="text">文本</option><option value="select">下拉</option></select>' +
      '<input class="bp-input" id="newColOpts" placeholder="下拉选项，逗号分隔" style="width:190px;">' +
      '<button class="btn sm primary" id="newColAdd">添加列</button>';
    host.appendChild(box);
    $('newColType').addEventListener('change', function () { $('newColOpts').disabled = this.value !== 'select'; });
    $('newColOpts').disabled = true;
    $('newColAdd').addEventListener('click', async function () {
      var name = $('newColName').value.trim();
      var type = $('newColType').value;
      if (!name) { alert('请填写列名'); return; }
      try {
        await api('/api/assets/columns', { method: 'POST',
          body: { name: name, type: type, options: $('newColOpts').value } });
        $('newColName').value = ''; $('newColOpts').value = '';
        await bootstrap();
        if (state.cols.indexOf(name) < 0) state.cols.push(name);
        saveCols(); renderColCfg(); renderTable(); alert('列已添加');
      } catch (e) { alert('添加失败：' + e.message); }
    });
  }

  function portSummary(code) {
    if (!code || !CABLE.loaded) return '—';
    var ports = CABLE.ports.filter(function (p) { return p.asset_code === code; });
    if (!ports.length) return '—';
    var parts = ports.map(function (p) {
      var ip = p.ip ? '(' + p.ip + ')' : '';
      return p.port_name + ip;
    });
    return parts.join('；');
  }
  function cellValue(r, col) {
    switch (col) {
      case '资产唯一编码': return r.code;
      case '所属组织': return r.org;
      case '所属用户': return r.owner || r.user;
      case '省份': return personOf(r.owner || r.user).province || '—';
      case '城市': return personOf(r.owner || r.user).city || '—';
      case '区县': return personOf(r.owner || r.user).district || '—';
      case '详细地址': return personOf(r.owner || r.user).address || '—';
      case '资产名称': return r.name;
      case '资产类型': return r.type || '—';
      case '型号': return r.model || '—';
      case '序列号': return r.serial_no || '—';
      case '接口信息': return portSummary(r.code);
      case '供应商': return r.source || '—';
      case '入库类型': return r.in_type || r.inType;
      case '设备状态': return r.status || '在用';
      case '机房': return r.room || '—';
      case '机柜': return r.cabinet || '—';
      case '所占U数': return r.u_count || '—';
      case '经办人': return r.operator || '—';
      case '来源': return r.source || '—';
      case '入库日期': return r.date;
      case '附件': return (r.files && r.files.length) ? (r.files.length + ' 个') : '—';
      default: return (r.custom && r.custom[col]) ? r.custom[col] : '—';
    }
  }

  function renderTable() {
    var head = document.querySelector('#assetTable thead');
    var body = document.querySelector('#assetTable tbody');
    var cardHost = $('cardPreview');
    var isCard = state.preview === 'card';
    var cols = displayCols();
    $('assetTable').classList.toggle('hidden', isCard);
    $('assetTable').style.minWidth = Math.max(1180, cols.length * 132) + 'px';
    cardHost.classList.toggle('hidden', !isCard);

    head.innerHTML = '<tr><th style="width:110px;">' +
      '<input type="checkbox" id="headCheck" class="head-check" title="全选本页">' +
      '<span style="margin-left:5px;">序号</span></th>' +
      cols.map(function (c) {
        var active = !!state.filters[c];
        return '<th><span class="th-inner">' + esc(columnLabel(c)) +
          '<button class="filter-btn' + (active ? ' active' : '') + '" data-filter="' + esc(c) + '"' +
          ' title="' + (active ? '已筛选，点击修改' : '按此列筛选') + '">' + (active ? '▼' : '▽') + '</button>' +
          '</span></th>';
      }).join('') + '</tr>';
    var rows = currentRows();
    var total = rows.length;
    var start = (state.page - 1) * state.pageSize;
    var pageRows = rows.slice(start, start + state.pageSize);
    var ledgerObj = myLedgers.filter(function (l) { return String(l.id) === String(state.view); })[0];
    var viewName = state.view === 'my' ? ('我的资产台账（' + simUser + '）')
      : (isLedgerView() ? (ledgerObj ? ledgerObj.name : '自定义台账 #' + state.view)
      : (state.view === 'inventory' ? '库存台账（示例）' : '巡检记录（示例）'));
    var filterCount = Object.keys(state.filters).length;
    $('listMeta').textContent = viewName + ' · ' + (filterCount ? ('筛选后 ' + total + ' 条 / 全部 ' +
      (state.view === 'my' ? assetsOf(simUser).length : demoLedgerRows(state.view).length) + ' 条') : ('共 ' + total + ' 条')) +
      ' · 第 ' + state.page + ' 页' +
      (isCard ? '' : ' · 左右拖动表格可查看更多列') +
      (isLedgerView() ? (isMirrorLedger(state.view) ? '（资产镜像台账，只读，自动同步）' : '（自定义台账，编辑请在编辑器中进行）')
        : (state.view === 'my' ? '' : '（示例数据，只读）'));
    $('btnClearFilters').classList.toggle('hidden', filterCount === 0);

    body.innerHTML = pageRows.map(function (r, idx) {
      var title = isLedgerView() ? ('台账行 ' + r._rowIndex) : (r.name + '（' + r.code + '）');
      var sel = isSelected(r.code);
      return '<tr class="' + (canOperate() ? 'clickable' : '') + (sel ? ' sel-row' : '') + '" data-code="' + esc(r.code) + '">' +
        '<td><span class="row-check-wrap">' +
        '<input type="checkbox" class="row-check" data-code="' + esc(r.code) + '"' + (sel ? ' checked' : '') +
        (canOperate() ? '' : ' disabled') + '>' +
        (start + idx + 1) + '</span></td>' +
        cols.map(function (c) {
          var v = displayCellValue(r, c);
          if (c === '入库类型') {
            var cls = v === '采购入库' ? 'tag-green' : 'tag-blue';
            return '<td><span class="tag ' + cls + '">' + esc(v) + '</span></td>';
          }
          if (c === '设备状态') {
            var scls = v === '故障' ? 'tag-red' : v === '维修中' ? 'tag-amber' :
              v === '在用' ? 'tag-green' : v === '报废' ? 'tag-gray' : 'tag-blue';
            return '<td><span class="tag ' + scls + '">' + esc(v) + '</span></td>';
          }
          var longCols = ['详细地址', '资产名称', '来源', '供应商', '机房'];
          var tdCls = longCols.indexOf(c) >= 0 ? ' class="long-text"' : '';
          return '<td' + tdCls + ' title="' + esc(v || title) + '">' + esc(v) + '</td>';
        }).join('') + '</tr>';
    }).join('') || '<tr><td colspan="' + (cols.length + 1) + '" class="empty">' +
      (filterCount ? '没有符合当前筛选条件的记录，请调整或清除筛选' :
        '台账为空，请先在上方「出入库操作」采购入库，或在对方出库后接收调拨') + '</td></tr>';

    // 全选框状态：本页全选则 checked，部分选中则半选
    var hc = $('headCheck');
    if (hc) {
      var pageCodes = pageRows.map(function (r) { return r.code; });
      var all = pageCodes.length > 0 && pageCodes.every(function (c) { return isSelected(c); });
      var some = pageCodes.some(function (c) { return isSelected(c); });
      hc.checked = all;
      hc.indeterminate = !all && some;
      hc.disabled = !canOperate() || !pageCodes.length;
      hc.addEventListener('change', function () { toggleSelectAll(this.checked); });
    }
    head.querySelectorAll('.filter-btn').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (filterCol === btn.dataset.filter && !$('filterPanel').classList.contains('hidden')) {
          closeFilterPanel();
        } else {
          openFilterPanel(btn.dataset.filter, btn);
        }
      });
    });
    body.querySelectorAll('.row-check').forEach(function (cb) {
      cb.addEventListener('click', function (e) { e.stopPropagation(); });
      cb.addEventListener('change', function () { toggleSelect(cb.dataset.code, cb.checked); });
    });
    var rowTimer = null;
    function rowClick(code) {
      if (isLedgerView()) return;
      clearTimeout(rowTimer);
      rowTimer = setTimeout(function () { openEditModal(code); }, 220);
    }
    function rowDblClick(code) {
      if (isLedgerView()) return;
      clearTimeout(rowTimer);
      openEditModal(code);
    }
    body.querySelectorAll('tr[data-code]').forEach(function (tr) {
      tr.addEventListener('click', function (e) {
        if (e.target.closest('input')) return;
        rowClick(tr.dataset.code);
      });
      tr.addEventListener('dblclick', function (e) {
        if (e.target.closest('input')) return;
        rowDblClick(tr.dataset.code);
      });
    });
    updateBatchBar();

    cardHost.innerHTML = pageRows.map(function (r, idx) {
      var sel = isSelected(r.code);
      return '<div class="subcard' + (sel ? ' sel-row' : '') + '" data-code="' + esc(r.code) + '" style="margin-bottom:10px;' + (canOperate() ? 'cursor:pointer;' : '') + '">' +
        '<div class="t"><input type="checkbox" class="row-check" data-code="' + esc(r.code) + '"' + (sel ? ' checked' : '') +
        (canOperate() ? '' : ' disabled') + '> ' +
        '<span class="ic">#</span> ' + esc(r.code) + ' · ' + esc(r.name) + '</div>' +
        '<p>' + cols.filter(function (c) { return c !== '资产唯一编码' && c !== '资产名称'; })
          .map(function (c) { return esc(c) + '：' + esc(displayCellValue(r, c)); }).join('　') + '</p></div>';
    }).join('') +
      '<div style="display:flex;gap:8px;align-items:center;margin-top:10px;">' +
      '<button class="btn sm" id="prevPage"' + (state.page <= 1 ? ' disabled' : '') + '>上一页</button>' +
      '<span class="hint">第 ' + state.page + ' 页</span>' +
      '<button class="btn sm" id="nextPage"' + (start + state.pageSize >= total ? ' disabled' : '') + '>下一页</button></div>';
    cardHost.querySelectorAll('.row-check').forEach(function (cb) {
      cb.addEventListener('click', function (e) { e.stopPropagation(); });
      cb.addEventListener('change', function () { toggleSelect(cb.dataset.code, cb.checked); });
    });
    cardHost.querySelectorAll('[data-code]').forEach(function (el) {
      if (el.tagName === 'INPUT') return;
      el.addEventListener('click', function (e) {
        if (e.target.closest('input')) return;
        rowClick(el.dataset.code);
      });
      el.addEventListener('dblclick', function (e) {
        if (e.target.closest('input')) return;
        rowDblClick(el.dataset.code);
      });
    });
    var pp = $('prevPage'), np = $('nextPage');
    if (pp) pp.addEventListener('click', function () { state.page--; renderTable(); });
    if (np) np.addEventListener('click', function () { state.page++; renderTable(); });
  }

  /* ---------- 6 大业务模块（保留原 demo 内容，统计改为真实条数） ---------- */
  var MODULES = {
    inout: {
      title: '出入库', desc: '登记资产的入库、出库业务，关联单据与经手人；所有操作留痕可追溯。',
      cards: [
        { t: '🟢 采购入库', p: '随机生成唯一编码，上传采购单附件留存。', fields: ['采购日期', '供应商'] },
        { t: '📥 接收调拨', p: '选择对方发来的待接收单，来源自动带出不可改。', fields: ['机房', '机柜', '所占U数', '接收经办人'] },
        { t: '📤 出库登记', p: '从我的台账选资产、指定接收方，生成待接收单。', fields: ['接收方', '出库经办人'] }
      ]
    },
    transfer: {
      title: '调拨转移', desc: '部门 / 人员 / 位置变更，全流程留痕，记录变更前后的值。',
      cards: [
        { t: '🏢 部门变更', p: '将资产调拨到其他部门。', fields: ['调入部门', '调拨原因'] },
        { t: '👤 人员变更', p: '变更资产负责人 / 使用人。', fields: ['新负责人', '交接日期'] },
        { t: '📍 位置变更', p: '机房、机柜或存放位置调整。', fields: ['新位置', '变更原因'] }
      ],
      timeline: [['2026-09-12', '部门变更：技术部 → 运维部'], ['2026-06-03', '位置变更：A机房-03柜 → 核心机房-08柜']]
    },
    maint: {
      title: '维修保养', desc: '报修单、维修记录、保养计划与到期提醒。',
      cards: [
        { t: '🛠️ 报修单', p: '提交报修，填写故障现象、紧急程度。', fields: ['故障现象', '紧急程度'] },
        { t: '🔧 维修记录', p: '记录维修过程、配件、费用。', fields: ['维修方', '维修费用'] },
        { t: '📅 保养计划', p: '设置保养周期与到期提醒。', fields: ['保养周期', '提醒天数'] }
      ]
    },
    count: {
      title: '盘点', desc: '盘点计划、PDA/扫码盘点、盘盈盘亏处理与差异审批。',
      cards: [
        { t: '📋 盘点计划', p: '创建盘点任务，指定范围与盘点人。', fields: ['盘点范围', '截止时间'] },
        { t: '📱 PDA/扫码盘点', p: '通过 PDA 或扫码录入实盘数量。（占位）', fields: ['扫码设备', '盘点批次'] },
        { t: '⚖️ 盘盈盘亏', p: '比对账实差异并生成处理单。', fields: ['账面数量', '实盘数量'] },
        { t: '✅ 差异审批', p: '差异结果提交审批。', fields: ['审批人', '审批意见'] }
      ]
    },
    dispose: {
      title: '报废处置', desc: '报废申请、审批、处置方式与残值记录。',
      cards: [
        { t: '📝 报废申请', p: '提交报废申请，填写原因与预计残值。', fields: ['报废原因', '预计残值'] },
        { t: '✅ 报废审批', p: '按审批流审核。', fields: ['审批人', '审批意见'] },
        { t: '♻️ 处置方式', p: '变卖 / 拆解 / 捐赠 / 销毁。', fields: ['处置方式', '处置日期'] },
        { t: '💰 残值记录', p: '登记残值回收金额。', fields: ['实际残值', '凭证编号'] }
      ]
    },
    ledger: {
      title: '资产台账', desc: '多条件查询、组合筛选、导出。',
      cards: [
        { t: '🔍 多条件查询', p: '按编号、名称、组织、状态组合查询。', fields: ['关键词', '所属组织'] },
        { t: '🎯 组合筛选', p: '多维度筛选，快速定位。', fields: ['资产类型', '机房'] },
        { t: '📤 导出', p: '导出当前筛选结果。（占位）', fields: ['导出字段', '文件格式'] }
      ]
    }
  };
  function renderModule(key) {
    var m = MODULES[key];
    if (!m) return '';
    var html = '<h4>' + esc(m.title) + '</h4><p class="mod-desc">' + esc(m.desc) + '</p>';
    html += '<div class="stat-row">' +
      '<div class="stat"><div class="n">' + assetsOf(simUser).length + '</div><div class="l">台账资产总数</div></div>' +
      '<div class="stat"><div class="n">' + (state.addedByUser[simUser] || 0) + '</div><div class="l">本次会话入库</div></div>' +
      '<div class="stat"><div class="n">' + locations.length + '</div><div class="l">可选位置数</div></div>' +
      '</div>';
    html += '<div class="subgrid">' + m.cards.map(function (c) {
      return '<div class="subcard"><div class="t"><span class="ic">' + esc(c.t.charAt(0)) + '</span>' + esc(c.t.slice(1)) + '</div>' +
        '<p>' + esc(c.p) + '</p>' +
        '<div class="form-row">' + c.fields.map(function (f) {
          return '<input type="text" placeholder="' + esc(f) + '">';
        }).join('') + '</div>' +
        '<div class="form-row"><button class="btn sm primary demo-act">提交（Demo）</button></div></div>';
    }).join('') + '</div>';
    if (m.timeline) {
      html += '<h4 style="margin-top:18px;">变更留痕</h4><div class="timeline">' +
        m.timeline.map(function (t) { return '<div class="ti"><b>' + esc(t[0]) + '</b>　' + esc(t[1]) + '</div>'; }).join('') + '</div>';
    }
    return html;
  }

  /* ---------- 抽屉（保留，从列表行按钮进入） ---------- */
  function openDrawer(idx) {
    state.current = currentRows()[idx];
    if (!state.current) return;
    $('drawerAsset').textContent = '资产编号：' + state.current.code + '　资产名称：' + state.current.name +
      '　所属组织：' + state.current.org;
    $('drawerBody').innerHTML = renderModule('inout');
    $('drawerTabs').querySelectorAll('.tab').forEach(function (t) { t.classList.toggle('active', t.dataset.mod === 'inout'); });
    $('drawer').classList.add('open'); $('overlay').classList.add('show');
  }
  function closeDrawer() { $('drawer').classList.remove('open'); $('overlay').classList.remove('show'); }
  /* ---------- 更新台账信息（点击列表行进入） ---------- */
  var editingCode = null;
  var editingReadOnly = false;
  /* ---------- 入库弹窗（采购 / 接收调拨） ---------- */
  var inTab = 'purchase';
  var selectedShip = null;

  function openInModal(tab) {
    inTab = tab || 'purchase';
    $('inTitle').textContent = inTab === 'out' ? '📤 出库登记' : '📥 出库入库登记';
    $('inModal').classList.add('show');
    $('inTabPurchase').classList.toggle('hidden', inTab !== 'purchase');
    $('inTabRecycle').classList.toggle('hidden', inTab !== 'recycle');
    $('inTabOut').classList.toggle('hidden', inTab !== 'out');
    $('inModal').querySelectorAll('.tab').forEach(function (t) {
      t.classList.toggle('active', t.dataset.intab === inTab);
    });
    $('inSubmit').textContent = inTab === 'out' ? '确认出库' : '确认入库';
    if (inTab === 'purchase') {
      $('inPurCode').value = '';
      $('inGenCode').click();
    } else if (inTab === 'recycle') {
      selectedShip = null;
      $('inRecForm').classList.add('hidden');
      renderPendingList();
      updateBadges();
    } else {
      initOutboundForm();
    }
  }
  function closeInModal() { $('inModal').classList.remove('show'); }

  function renderPendingList() {
    var host = $('inPendingList');
    var list = pendingFor(simUser);
    if (!list.length) {
      host.innerHTML = '<div class="ship-empty">暂无发给你的待接收单。请让对方在「出库登记」中指定你为接收方，或切换顶部模拟身份演示。</div>';
      return;
    }
    host.innerHTML = list.map(function (s) {
      return '<div class="ship-card' + (selectedShip && selectedShip.id === s.id ? ' sel' : '') + '" data-ship="' + esc(s.id) + '">' +
        '<div class="sc-t"><span class="tag tag-blue">待接收</span>' + esc(s.code) + ' · ' + esc(s.name) + '</div>' +
        '<div class="sc-m">来源：' + esc(s.fromUser) + ' / ' + esc(s.fromOrg) + '（经办 ' + esc(s.fromOperator) + '）　发出：' + esc(s.date) +
        (s.serialNo ? '　序列号：' + esc(s.serialNo) : '') + (s.note ? '　备注：' + esc(s.note) : '') +
        esc(attachSummary(s.attachments)) + '</div></div>';
    }).join('');
    host.querySelectorAll('[data-ship]').forEach(function (el) {
      el.addEventListener('click', function () { selectShip(el.dataset.ship); });
    });
  }

  function selectShip(id) {
    var found = null;
    pendingFor(simUser).forEach(function (s) { if (s.id === id) found = s; });
    if (!found) return;
    selectedShip = found;
    $('inRecCode').value = found.code;
    $('inRecName').value = found.name;
    $('inRecSerial').value = found.serialNo || '';
    var recModel = MODELS.filter(function (m) { return m.name === (found.model || ''); })[0];
    setModelPicker('inRec', recModel ? recModel.id : '');
    $('inRecSource').value = found.fromUser + ' / ' + found.fromOrg;
    $('inRecSrcOperator').value = found.fromOperator;
    $('inRecDate').value = nowDate();
    renderOrgSelect($('inRecOrg'), CURRENT_ORG_ID);
    $('inRecOperator').value = simUser;
    fillLocationSelects();
    var attEl = $('inRecAttach');
    if (attEl) {
      attEl.classList.toggle('hidden', !(found.attachments && found.attachments.length));
      attEl.textContent = '📎 本单交接单：' + (found.attachments || []).map(function (f) { return f.name; }).join('、');
    }
    renderPendingList();
    $('inRecForm').classList.remove('hidden');
  }

  async function submitInbound() {
    if (inTab === 'out') return submitOutbound();
    if (inTab === 'purchase') {
      var code = $('inPurCode').value.trim();
      var name = $('inPurName').value.trim();
      var purModel = getModelPicker('inPur');
      if (!code || !name) { alert('请填写资产编码和名称'); return; }
      if (!purModel.id) { alert('请选择型号（可点 ＋ 新增）'); return; }
      try {
        await api('/api/assets', { method: 'POST', body: {
          code: code, name: name, type: $('inPurType').value.trim(),
          org_id: $('inPurOrg').value || null,
          model: purModel.name, model_id: purModel.id,
          serial_no: $('inPurSerial').value.trim(), status: $('inPurStatus').value || '在用',
          source: $('inPurVendor').value.trim(), date: $('inPurDate').value.trim() || nowDate(),
          in_type: '采购入库', room: $('inPurRoom').value || '',
          cabinet: $('inPurCabinet').value || '', u_count: getMultiValues($('inPurU')),
          operator: simUser
        }});
        if (pendingFiles.length) await uploadAttachments('asset', code, pendingFiles);
        pendingFiles = [];
        try { await api('/api/cabling/ports/generate', { method: 'POST', body: {
          code: code, model: purModel.name, model_id: purModel.id
        } }); } catch (e) {}
        await bootstrap(); await loadCabling();
        state.view = 'my'; state.page = 1; renderMyLedgerCard(); renderTable(); closeInModal();
        alert('入库成功，已追加到「' + USER + '的资产台账」\n编码：' + code);
      } catch (e) { alert('入库失败：' + e.message); }
    } else {
      if (!selectedShip) { alert('请先选择一张待接收单'); return; }
      try {
        await api('/api/shipments/' + encodeURIComponent(selectedShip.id) + '/receive', { method: 'POST', body: {
          org_id: $('inRecOrg').value || null,
          room: $('inRecRoom').value || '', cabinet: $('inRecCabinet').value || '',
          u_count: getMultiValues($('inRecU')),
          operator: $('inRecOperator').value.trim() || simUser,
          model: getModelPicker('inRec').name, model_id: getModelPicker('inRec').id,
          status: $('inRecStatus').value || '在用',
          date: $('inRecDate').value.trim() || nowDate()
        }});
        try { await api('/api/cabling/ports/generate', { method: 'POST', body: {
          code: selectedShip.code, model: getModelPicker('inRec').name,
          model_id: getModelPicker('inRec').id
        } }); } catch (e) {}
        await bootstrap(); await loadCabling();
        state.view = 'my'; state.page = 1; renderMyLedgerCard(); renderTable(); closeInModal();
        alert('接收成功，资产已入账');
      } catch (e) { alert('接收失败：' + e.message); }
    }
  }

  async function openEditModal(code) {
    var asset = null;
    assetsOf(simUser).forEach(function (a) { if (a.code === code) asset = a; });
    if (!asset) { alert('资产不存在'); return; }
    try {
      var detail = await api('/api/assets/' + encodeURIComponent(code));
      asset.attachments = detail.attachments || [];
      asset.timeline = detail.timeline || [];
    } catch (e) { alert('加载资产详情失败：' + e.message); }
    editingCode = code;
    editingAsset = asset;
    editingReadOnly = !isMine(asset) && !IS_SUPER;
    showEditPage('base');
    var host = $('editFields');
    function textField(label, key, value, readonly) {
      return '<div class="fld"><label>' + esc(label) + '</label>' +
        '<input type="text" data-edit="' + key + '" value="' + esc(value || '') + '"' +
        (readonly ? ' readonly' : '') + '></div>';
    }
    var html = '';
    html += textField('资产唯一编码（不可改）', 'code', asset.code, true);
    html += textField('所属用户（不可改）', 'user', asset.user, true);
    html += textField('资产名称', 'name', asset.name, false);
    html += locationFieldHtml('资产类型', 'type', asset.type, 'type');
    html += '<div class="fld full"><label>厂商 / 型号（可搜索，可点 ＋ 新增）</label>' +
      modelPickerHtml('edit', modelIdOfAsset(asset), false) + '</div>';
    html += textField('序列号', 'serial_no', asset.serial_no, false);
    html += '<div class="fld"><label>所属组织</label><select data-edit="org_id">' +
      orgOptionHtml(orgIdOfAsset(asset)) + '</select></div>';
    html += textField('入库类型', 'in_type', asset.in_type || asset.inType || '', false);
    html += locationFieldHtml('机房', 'room', asset.room || '', 'room');
    html += locationFieldHtml('机柜', 'cabinet', asset.cabinet || '', 'cabinet');
    html += locationFieldHtml('所占U数', 'u_count', asset.u_count || '', 'u');
    html += textField('经办人', 'operator', asset.operator, false);
    html += textField('来源 / 供应商', 'source', asset.source, false);
    html += textField('入库日期', 'date', asset.date, false);
    html += locationFieldHtml('设备状态', 'status', asset.status || '在用', 'status');
    ASSET_COLUMNS.forEach(function (c) {
      var v = (asset.custom || {})[c.name] || '';
      if (c.type === 'select') {
        html += '<div class="fld"><label>' + esc(c.name) + '</label><select data-custom="' + esc(c.name) + '">' +
          '<option value="">（未填写）</option>' + (c.options || []).map(function (o) {
            return '<option value="' + esc(o) + '"' + (v === o ? ' selected' : '') + '>' + esc(o) + '</option>';
          }).join('') + '</select></div>';
      } else {
        html += '<div class="fld"><label>' + esc(c.name) + '</label>' +
          '<input type="text" data-custom="' + esc(c.name) + '" value="' + esc(v) + '"></div>';
      }
    });
    host.innerHTML = html;
    bindEditModelPicker();
    if (editingReadOnly) {
      host.querySelectorAll('input,select,button').forEach(function (el) {
        if (el.matches('[data-loc-cfg]')) { el.disabled = true; return; }
        el.disabled = true;
        if (el.tagName === 'INPUT') el.readOnly = true;
      });
      $('editSave').classList.add('hidden');
      $('editGenPorts').classList.add('hidden');
      $('editAddPort').classList.add('hidden');
      $('editAddLink').classList.add('hidden');
      $('editHint').textContent = '👁 只读查看：这是其他成员的资产，你不能修改；可查看接口连接、附件与生命周期。';
    } else {
      $('editSave').classList.remove('hidden');
      $('editGenPorts').classList.remove('hidden');
      $('editAddPort').classList.remove('hidden');
      $('editAddLink').classList.remove('hidden');
      $('editHint').textContent = '修改后点击「保存更新」，变更会写回当前台账并记入全生命周期。资产唯一编码与所属用户为归属字段不可修改，其余字段（含自定义列）均可编辑。';
    }
    renderEditAttachments(asset);
    renderLifeTimeline(asset);
    renderEditPorts();
    $('editModal').classList.add('show');
  }
  function bindEditModelPicker() {
    var host = $('editFields').querySelector('[data-mp="edit"]');
    if (!host) return;
    MODEL_PICKERS.edit = { host: host, onChange: function () {} };
    var vs = host.querySelector('[data-mp-vendor]');
    var ms = host.querySelector('[data-mp-model]');
    var se = host.querySelector('[data-mp-search]');
    function refresh() {
      var prev = ms.value;
      ms.innerHTML = modelOptionsHtml(vs.value, prev, false, se.value);
      if (!ms.options.length) ms.innerHTML = '<option value="">（无型号，点 ＋ 新增）</option>';
    }
    vs.addEventListener('change', refresh);
    se.addEventListener('input', refresh);
    se.addEventListener('search', refresh);
    host.querySelector('[data-mp-add]').addEventListener('click', function () {
      modelPickerTarget = 'edit'; openModelAddModal();
    });
  }
  async function ensureCabling() {
    if (!CABLE.loaded) await loadCabling();
  }
  async function renderEditPorts() {
    var host = $('editPorts');
    if (!host || !editingCode) return;
    try {
      await ensureCabling();
    } catch (e) { host.innerHTML = '<div class="ep-empty">接口数据加载失败：' + esc(e.message) + '</div>'; return; }
    var ports = CABLE.ports.filter(function (p) { return p.asset_code === editingCode; });
    if (!ports.length) {
      host.innerHTML = '<div class="ep-empty">该资产暂无端口，可点下方「按型号生成端口」或「手动加端口」。</div>';
      return;
    }
    if (editingReadOnly) {
      host.innerHTML = ports.map(function (p) {
        return '<div class="ep-row"><span class="ep-name">' + esc(p.port_name) + '</span>' +
          '<span class="ep-type">' + esc(p.port_type) + '</span>' +
          '<input class="ep-ip" type="text" value="' + esc(p.ip || '') + '" readonly placeholder="IP 地址">' +
          '<span class="ep-peer">' + (p.occupied
            ? '→ ' + esc(p.peer_asset || '') + ' / ' + esc(p.peer_port || '') +
              (p.peer_ip ? ' (' + esc(p.peer_ip) + ')' : '')
            : '空闲') + '</span></div>';
      }).join('');
      return;
    }
    host.innerHTML = ports.map(function (p) {
      var peer = p.occupied
        ? '<span class="ep-peer">→ ' + esc(p.peer_asset || '') + ' / ' + esc(p.peer_port || '') +
          (p.peer_ip ? ' (' + esc(p.peer_ip) + ')' : '') + '</span>' +
          '<button type="button" class="ep-btn danger" data-ep-unlink="' + p.link_id + '">断开</button>'
        : '<div class="pp" data-pp>' +
          '<input type="text" class="pp-input" placeholder="搜索全局设备 / 型号 / 网口 / IP" autocomplete="off">' +
          '<input type="hidden" data-ep-target="' + p.id + '">' +
          '<div class="pp-menu hidden"></div></div>' +
          '<button type="button" class="ep-btn" data-ep-link="' + p.id + '">连接</button>';
      return '<div class="ep-row"><span class="ep-name">' + esc(p.port_name) + '</span>' +
        '<span class="ep-type">' + esc(p.port_type) + '</span>' +
        '<input class="ep-ip" type="text" data-ep-ip="' + p.id + '" value="' + esc(p.ip || '') + '" placeholder="IP 地址">' +
        peer + '<button type="button" class="ep-btn danger" data-ep-del="' + p.id + '">删除</button></div>';
    }).join('');
  }
  function peerPortText(p) {
    return [p.asset_code, p.asset_name, p.asset_model, p.model_name, p.vendor_name,
            p.port_name, p.port_type, p.ip].join(' ').toLowerCase();
  }
  function peerPortLabel(p) {
    return p.asset_name + '（' + p.asset_code + '） / ' + p.port_name +
      (p.ip ? ' (' + p.ip + ')' : '');
  }
  function showPeerPortMenu(box) {
    var input = box.querySelector('.pp-input');
    var menu = box.querySelector('.pp-menu');
    var kw = String(input.value || '').trim().toLowerCase();
    var list = CABLE.ports.filter(function (p) {
      return p.asset_code !== editingCode && !p.occupied && (!kw || peerPortText(p).indexOf(kw) >= 0);
    });
    menu.innerHTML = list.length
      ? list.slice(0, 80).map(function (p) {
          return '<div class="pp-item" data-peer-port="' + p.id + '">' + esc(peerPortLabel(p)) + '</div>';
        }).join('') + (list.length > 80 ? '<div class="pp-more">仅显示前 80 条，请继续输入缩小范围</div>' : '')
      : '<div class="pp-empty">无匹配的空闲端口</div>';
    menu.classList.remove('hidden');
  }
  function hidePeerPortMenus(except) {
    document.querySelectorAll('#editPorts .pp-menu').forEach(function (m) {
      if (m !== except) m.classList.add('hidden');
    });
  }
  /* ---------- 附件：Demo 把文件读成 dataURL 存入 localStorage ---------- */
  var MAX_ATTACH_BYTES = 2 * 1024 * 1024; // 单文件上限 2MB
  function readFilesToAttachments(files) {
    return new Promise(function (resolve) {
      var arr = Array.prototype.slice.call(files || []);
      var out = [], skipped = [];
      var i = 0;
      function next() {
        if (i >= arr.length) return resolve({ attachments: out, skipped: skipped });
        var f = arr[i++];
        if (f.size > MAX_ATTACH_BYTES) { skipped.push(f.name + '（超过 2MB）'); return next(); }
        var fr = new FileReader();
        fr.onload = function () {
          out.push({ name: f.name, size: f.size, type: f.type || '', dataUrl: fr.result });
          next();
        };
        fr.onerror = function () { skipped.push(f.name + '（读取失败）'); next(); };
        fr.readAsDataURL(f);
      }
      next();
    });
  }
  var pendingFiles = [];
  async function uploadAttachments(ownerType, ownerId, files) {
    for (var i = 0; i < files.length; i++) {
      var fd = new FormData();
      fd.append('file', files[i]);
      await api('/api/assets/' + encodeURIComponent(ownerId) + '/attachments', { method: 'POST', body: fd });
    }
  }
  function notifySkipped(skipped) {
    if (skipped && skipped.length) alert('以下附件未加入（Demo 单文件上限 2MB）：\n' + skipped.join('\n'));
  }
  function downloadAttachment(att) {
    if (!att) return;
    var a = document.createElement('a');
    a.href = att.id ? ('/api/attachments/' + att.id + '/download') : att.dataUrl;
    a.download = att.filename || att.name || 'attachment';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
  }
  function dataUrlToText(dataUrl) {
    try {
      var b64 = String(dataUrl).split(',')[1] || '';
      var bin = atob(b64);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder('utf-8').decode(bytes);
    } catch (e) { return ''; }
  }
  function previewAttachment(att) {
    if (!att) return;
    var type = (att.mime || att.type || '').toLowerCase();
    var name = att.filename || att.name || '';
    var url = att.id ? ('/api/attachments/' + att.id + '/download') : att.dataUrl;
    if (!url) { alert('该附件没有可预览的内容'); return; }
    var win = window.open('', '_blank');
    if (!win) { alert('请允许弹出窗口后重试'); return; }
    var body;
    if (type.indexOf('image/') === 0) body = '<img src="' + url + '" style="max-width:100%;">';
    else if (type === 'application/pdf' || /\.pdf$/i.test(name)) body = '<iframe src="' + url + '" style="width:100%;height:90vh;border:0;"></iframe>';
    else if (type.indexOf('text/') === 0 || /\.(txt|csv|md|json|log|xml|html)$/i.test(name)) {
      body = '<h3>' + esc(name) + '</h3><div id="txtBody" style="white-space:pre-wrap;word-break:break-all;font-family:monospace;font-size:13px;border:1px solid #ddd;padding:12px;background:#fafafa;">加载中…</div>' +
        '<script>fetch(' + JSON.stringify(url) + ').then(function(r){return r.text();}).then(function(t){document.getElementById("txtBody").textContent=t;});<\/script>';
    }
    else body = '<p style="font-family:sans-serif;">附件：<b>' + esc(name) + '</b><br>此类型不支持内嵌预览，可点击下方按钮下载。</p>';
    win.document.write('<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + esc(name) + '</title></head><body style="margin:16px;">' +
      body + '<div style="margin-top:14px;"><button onclick="window.print()">🖨️ 打印</button></div></body></html>');
    win.document.close();
  }
  function attachSummary(attachments) {
    if (!attachments || !attachments.length) return '';
    return '　📎 交接单：' + attachments.map(function (f) { return f.name; }).join('、');
  }
  function renderFileList(hostId, files) {
    var host = $(hostId);
    if (!host) return;
    host.innerHTML = files.map(function (f) {
      return '<div class="file-item">📎 <span>' + esc(f.name) + '</span>（' +
        (f.size ? Math.max(1, Math.round(f.size / 1024)) + ' KB' : 'Demo') + '，不上传）</div>';
    }).join('');
  }
  var outFiles = [], batchOutFiles = [];
  function bindFileInput(inputId, hostId, stateKey) {
    var input = $(inputId);
    if (!input) return;
    input.addEventListener('change', function () {
      var files = this.files;
      readFilesToAttachments(files).then(function (res) {
        if (stateKey === 'out') outFiles = res.attachments; else batchOutFiles = res.attachments;
        renderFileList(hostId, res.attachments);
        notifySkipped(res.skipped);
      });
    });
  }

  var editingAsset = null;
  async function reloadEditAttachments() {
    if (!editingCode || !editingAsset) return;
    try {
      var detail = await api('/api/assets/' + encodeURIComponent(editingCode));
      editingAsset.attachments = detail.attachments || [];
      renderEditAttachments(editingAsset);
    } catch (e) { alert('刷新附件失败：' + e.message); }
  }
  function renderEditAttachments(asset) {
    var host = $('editAttachList');
    if (!host) return;
    var files = asset.attachments || asset.files || [];
    if (!files.length) {
      host.innerHTML = '<span class="hint">该资产暂无附件，可点下方「添加附件」上传</span>';
      return;
    }
    host.innerHTML = files.map(function (f, i) {
      return '<div class="attach-item">' +
        '<span>📎</span><span class="an" data-att-preview="' + i + '">' + esc(f.filename || f.name) + '</span>' +
        '<span class="hint">' + (f.size ? Math.max(1, Math.round(f.size / 1024)) + ' KB' : '') + '</span>' +
        '<span class="aops">' +
        '<button class="btn sm" data-att-print="' + i + '">🖨️ 打印</button>' +
        '<button class="btn sm" data-att-download="' + i + '">⬇️ 下载</button>' +
        (f.id && (f.uploader === USER || IS_SUPER) ? '<button class="btn sm" data-att-del="' + i + '">🗑️ 删除</button>' : '') +
        '</span></div>';
    }).join('');
    host.querySelectorAll('[data-att-preview]').forEach(function (el) {
      el.addEventListener('click', function () { previewAttachment(files[Number(el.dataset.attPreview)]); });
    });
    host.querySelectorAll('[data-att-print]').forEach(function (el) {
      el.addEventListener('click', function () { previewAttachment(files[Number(el.dataset.attPrint)]); });
    });
    host.querySelectorAll('[data-att-download]').forEach(function (el) {
      el.addEventListener('click', function () { downloadAttachment(files[Number(el.dataset.attDownload)]); });
    });
    host.querySelectorAll('[data-att-del]').forEach(function (el) {
      el.addEventListener('click', async function () {
        var f = files[Number(el.dataset.attDel)];
        if (!f || !f.id) return;
        if (!confirm('删除附件「' + (f.filename || f.name) + '」？')) return;
        try {
          await api('/api/attachments/' + f.id, { method: 'DELETE' });
          await reloadEditAttachments();
        } catch (e) { alert('删除失败：' + e.message); }
      });
    });
  }
  function renderLifeTimeline(asset) {
    var host = $('editTimeline');
    if (!host) return;
    var list = asset.timeline || [];
    if (!list.length) {
      host.innerHTML = '<div class="life-empty">暂无流转记录（旧版演示数据）</div>';
      return;
    }
    host.innerHTML = list.slice().reverse().map(function (e) {
      var meta = [];
      meta.push('<span>📍 地点：<b>' + esc(e.place || '—') + '</b></span>');
      if (e.from) meta.push('<span>👤 来自：<b>' + esc(e.from) + '</b></span>');
      if (e.to) meta.push('<span>➡️ 给谁：<b>' + esc(e.to) + '</b></span>');
      var actorLabel = e.type === 'edit' ? '👤 更新人：' : '✍️ 经办：';
      meta.push('<span>' + actorLabel + '<b>' + esc(e.person || '—') + '</b></span>');
      var changesHtml = '';
      if (e.changes && e.changes.length) {
        changesHtml = '<div class="le-changes">' + e.changes.map(function (c) {
          return '<div class="le-change"><b>' + esc(c.field) + '</b>：' +
            '<span class="le-old">' + esc(c.old) + '</span> → <span class="le-new">' + esc(c.now) + '</span></div>';
        }).join('') + '</div>';
      }
      return '<div class="life-ev ev-' + esc(e.type || '') + '">' +
        '<div class="le-hd"><b>' + esc(e.title || e.type) + '</b>' +
        '<span class="le-time">' + esc(e.time || '') + '</span></div>' +
        '<div class="le-meta">' + meta.join('') + '</div>' +
        (e.note ? '<div class="le-note">' + esc(e.note) + '</div>' : '') +
        changesHtml +
        '</div>';
    }).join('');
  }
  function showEditPage(name) {
    document.querySelectorAll('#editTabs .et').forEach(function (b) {
      b.classList.toggle('active', b.dataset.editPage === name);
    });
    document.querySelectorAll('#editModal .edit-page').forEach(function (p) {
      p.classList.toggle('hidden', p.dataset.editPage !== name);
    });
  }
  function closeEditModal() { $('editModal').classList.remove('show'); editingCode = null; editingAsset = null; editingReadOnly = false; }
  async function saveEdit() {
    if (!editingCode) return;
    if (editingReadOnly) { alert('这是其他成员的资产，你只有查看权限'); return; }
    var asset = null;
    for (var i = 0; i < myAssets.length; i++) {
      if (myAssets[i].code === editingCode) { asset = myAssets[i]; break; }
    }
    if (!asset) { alert('资产不存在'); return; }
    var vals = {}, custom = {};
    Array.prototype.forEach.call($('editFields').querySelectorAll('[data-edit]'), function (el) {
      vals[el.dataset.edit] = el.multiple ? getMultiValues(el) : String(el.value || '').trim();
    });
    for (var rk in FIELD_CONFIGS) {
      if (FIELD_CONFIGS[rk].required && vals[rk] === '') {
        alert('请填写必填字段：' + rk); return;
      }
    }
    Array.prototype.forEach.call($('editFields').querySelectorAll('[data-custom]'), function (el) {
      custom[el.dataset.custom] = String(el.value || '').trim();
    });
    try {
      var editModel = getModelPicker('edit');
      var result = await api('/api/assets/' + encodeURIComponent(editingCode), { method: 'PUT', body: {
        name: vals['name'], type: vals['type'], model: editModel.name, model_id: editModel.id,
        serial_no: vals['serial_no'] || '',
        in_type: vals['in_type'] || '采购入库',
        org_id: vals['org_id'] || null, room: vals['room'] || '',
        cabinet: vals['cabinet'] || '', u_count: vals['u_count'] || '',
        operator: vals['operator'], source: vals['source'], date: vals['date'],
        status: vals['status'] || '在用', custom: custom
      }});
      await bootstrap(); await loadCabling();
      renderMyLedgerCard(); renderTable();
      var savedCode = editingCode;
      closeEditModal();
      alert(result.changes && result.changes.length
        ? ('台账信息已更新：' + savedCode + '\n' + result.changes.length + ' 个字段的变更已记入全生命周期')
        : '没有字段发生变化');
    } catch (e) { alert('保存失败：' + e.message); }
  }

  function qrSvc() {
    if (typeof window.QrCardService === 'undefined') {
      alert('二维码打印组件未加载，请刷新页面');
      return null;
    }
    return window.QrCardService;
  }
  /* 资产标签的可选字段（核心固定字段） */
  function qrFieldOptions() {
    return [
      ['name', '资产名称'], ['code', '资产唯一编码'], ['org', '所属组织'],
      ['type', '资产类型'], ['model', '型号'], ['serial_no', '序列号'],
      ['room', '机房'], ['cabinet', '机柜'], ['u_count', '所占U数'],
      ['operator', '经办人'], ['source', '来源'], ['date', '入库日期']
    ];
  }
  function qrFieldValue(asset, key) {
    return ({
      name: asset.name, code: asset.code, org: asset.org, type: asset.type,
      model: asset.model, serial_no: asset.serial_no || '',
      room: asset.room || '', cabinet: asset.cabinet || '', u_count: asset.u_count || '',
      operator: asset.operator, source: asset.source, date: asset.date
    })[key] || '';
  }
  function qrLinesFor(asset, cfg) {
    var lines = [];
    (cfg.columns || []).forEach(function (key) {
      var v = qrFieldValue(asset, key);
      if (!v) return;
      var label = '';
      qrFieldOptions().forEach(function (o) { if (o[0] === key) label = o[1]; });
      lines.push((label ? label + '：' : '') + v);
    });
    return lines;
  }

  function openQrLabelModal(assets) {
    var svc = qrSvc();
    if (!svc) return;
    if (!assets || !assets.length) { alert('请先选择要打印二维码的资产'); return; }
    qrTargets = assets;
    qrBound = true;
    var cfg = svc.loadPrintCfg();
    $('qrModalTitle').textContent = assets.length === 1
      ? ('🏷️ 二维码标签 · ' + assets[0].name)
      : ('🏷️ 批量打印二维码 · ' + assets.length + ' 项');
    $('qrInfo').textContent = assets.length === 1
      ? ('资产编码：' + assets[0].code + '　二维码内容即资产唯一编码，与扫码识别一致。')
      : ('已选 ' + assets.length + ' 项资产，将为每项生成一张标签。');
    $('qrTitle').value = cfg.title || '';

    // 纸张下拉（复用 PAPER_SIZES）
    var ps = $('qrPaper');
    ps.innerHTML = '';
    svc.PAPER_SIZES.forEach(function (p) {
      var o = document.createElement('option');
      o.value = p.id; o.textContent = p.id + ' (' + p.w + '×' + p.h + 'mm)';
      ps.appendChild(o);
    });
    var oc = document.createElement('option');
    oc.value = 'custom'; oc.textContent = '自定义';
    ps.appendChild(oc);
    var validPaper = !!svc.paperById(cfg.paper) || cfg.paper === 'custom';
    ps.value = validPaper ? cfg.paper : 'A4';
    $('qrPaperW').value = cfg.paperW || 210;
    $('qrPaperH').value = cfg.paperH || 297;
    $('qrPaperCustom').style.display = ps.value === 'custom' ? '' : 'none';

    $('qrLabelPreset').value = ['40x30', '50x30', 'custom'].indexOf(cfg.labelPreset) >= 0 ? cfg.labelPreset : '40x30';
    $('qrLabelW').value = cfg.labelW || 40;
    $('qrLabelH').value = cfg.labelH || 30;
    $('qrLabelCustom').style.display = $('qrLabelPreset').value === 'custom' ? '' : 'none';

    // 字段多选：默认勾选资产名称 + 编码
    var defaults = ['name', 'code'];
    var picked = cfg.columns && cfg.columns.length ? cfg.columns : defaults;
    $('qrFields').innerHTML = qrFieldOptions().map(function (o) {
      return '<label class="bp-field-check"><input type="checkbox" data-qrfield="' + esc(o[0]) + '"' +
        (picked.indexOf(o[0]) >= 0 ? ' checked' : '') + '> ' + esc(o[1]) + '</label>';
    }).join('');

    $('qrLabelModal').classList.add('show');
    refreshQrPreview();
  }
  function closeQrLabelModal() { $('qrLabelModal').classList.remove('show'); }

  function collectQrCfg() {
    var svc = qrSvc();
    var cfg = svc ? svc.defaultPrintCfg() : null;
    if (!cfg) return null;
    cfg.title = ($('qrTitle').value || '').trim();
    cfg.columns = [];
    Array.prototype.forEach.call($('qrFields').querySelectorAll('[data-qrfield]'), function (cb) {
      if (cb.checked) cfg.columns.push(cb.dataset.qrfield);
    });
    cfg.paper = $('qrPaper').value;
    cfg.paperW = Number($('qrPaperW').value) || 210;
    cfg.paperH = Number($('qrPaperH').value) || 297;
    cfg.labelPreset = $('qrLabelPreset').value;
    cfg.labelW = Number($('qrLabelW').value) || 40;
    cfg.labelH = Number($('qrLabelH').value) || 30;
    return cfg;
  }

  async function refreshQrPreview() {
    var svc = qrSvc();
    var host = $('qrPreview');
    if (!svc || !host) return;
    qrPreviewUrls.forEach(function (u) { try { URL.revokeObjectURL(u); } catch (e) {} });
    qrPreviewUrls = [];
    host.innerHTML = '';
    var cfg = collectQrCfg();
    svc.savePrintCfg(cfg);
    var lab = svc.effectiveLabel(cfg);
    var scale = Math.min(3.78, 220 / lab.w);
    // 预览最多显示 6 张，避免刷屏
    qrTargets.slice(0, 6).forEach(function (asset) {
      var card = document.createElement('div');
      card.className = 'bp-preview-card';
      card.style.width = Math.round(lab.w * scale) + 'px';
      card.style.minHeight = Math.round(lab.h * scale) + 'px';
      if (cfg.title) {
        var t = document.createElement('div');
        t.className = 'bp-preview-title';
        t.textContent = cfg.title;
        t.style.fontSize = Math.max(11, Math.min(20, lab.w * 0.5)) + 'px';
        card.appendChild(t);
      }
      svc.renderCard(asset.code, qrLinesFor(asset, cfg), svc.printTemplate(cfg)).then(function (blob) {
        var url = URL.createObjectURL(blob);
        qrPreviewUrls.push(url);
        var img = document.createElement('img');
        img.className = 'bp-preview-img';
        img.src = url; img.alt = '标签预览';
        card.appendChild(img);
      }).catch(function (e) {
        host.innerHTML = '<span class="bp-preview-empty">预览生成失败：' + esc(e && e.message ? e.message : e) + '</span>';
      });
      host.appendChild(card);
    });
  }

  async function doQrPrint() {
    var svc = qrSvc();
    if (!svc || !qrTargets.length) return;
    var cfg = collectQrCfg();
    svc.savePrintCfg(cfg);
    var btn = $('qrPrint');
    var old = btn.textContent;
    btn.disabled = true; btn.textContent = '生成中…';
    try {
      var cards = [];
      for (var i = 0; i < qrTargets.length; i++) {
        var asset = qrTargets[i];
        var blob = await svc.renderCard(asset.code, qrLinesFor(asset, cfg), svc.printTemplate(cfg));
        cards.push({ dataUrl: await svc.blobToDataURL(blob), title: cfg.title });
      }
      if (!cards.length) { alert('没有可打印的二维码'); return; }
      var html = svc.buildPrintHtml(cards, cfg);
      svc.printHtml(html, function (e) { alert('唤起打印失败：' + (e && e.message ? e.message : e)); });
    } catch (e) {
      alert('二维码打印失败：' + (e && e.message ? e.message : e));
    } finally {
      btn.disabled = false; btn.textContent = old;
    }
  }

  /* ---------- 批量导入 ---------- */
  var importState = { headers: [], rows: [], map: {}, previewDone: false,
    previewHasErrors: false, conflicts: [], overwrite: false, finished: false };
  var IMPORT_TARGETS = [
    { key: 'code', label: '资产唯一编码', required: false },
    { key: 'name', label: '资产名称', required: true },
    { key: 'vendor', label: '厂商', required: false },
    { key: 'model', label: '型号', required: false },
    { key: 'serial_no', label: '序列号', required: false },
    { key: 'type', label: '资产类型', required: false },
    { key: 'status', label: '设备状态', required: false },
    { key: 'room', label: '机房', required: false },
    { key: 'cabinet', label: '机柜', required: false },
    { key: 'u_count', label: '所占U数', required: false },
    { key: 'operator', label: '经办人', required: false },
    { key: 'source', label: '来源', required: false },
    { key: 'date', label: '入库日期', required: false }
  ];
  function importTargetList() {
    var custom = ASSET_COLUMNS.map(function (c) {
      return { key: 'custom:' + c.name, label: c.name, custom: true,
        name: c.name, type: c.type, options: c.options || [], required: false };
    });
    return IMPORT_TARGETS.concat(custom);
  }
  function importFieldValue(row, target) {
    return target.custom ? ((row.custom || {})[target.name] || '') : (row[target.key] || '');
  }

  function resetImport() {
    importState = { headers: [], rows: [], map: {}, previewDone: false,
      previewHasErrors: false, conflicts: [], overwrite: false, finished: false };
    $('impFileInfo').classList.add('hidden');
    $('impMapArea').classList.add('hidden');
    $('impPreviewArea').classList.add('hidden');
    $('impOptionsArea').classList.add('hidden');
    $('impConflictArea').classList.add('hidden');
    $('impResultArea').classList.add('hidden');
    $('impConflictList').innerHTML = '';
    $('impSubmit').disabled = true;
    $('impSubmit').textContent = '校验并预览';
    $('impFile').value = '';
    var atomic = document.querySelector('input[name="impMode"][value="atomic"]');
    if (atomic) atomic.checked = true;
  }
  function invalidateImportPreview() {
    importState.previewDone = false;
    importState.previewHasErrors = false;
    importState.conflicts = [];
    importState.overwrite = false;
    importState.finished = false;
    $('impOptionsArea').classList.add('hidden');
    $('impConflictArea').classList.add('hidden');
    $('impResultArea').classList.add('hidden');
    $('impSubmit').textContent = '校验并预览';
  }
  function downloadAssetImportTpl() {
    if (typeof XLSX === 'undefined') { alert('Excel 库未加载，请刷新页面'); return; }
    var header = ['资产唯一编码', '资产名称', '厂商', '型号', '序列号', '资产类型', '设备状态',
                  '机房', '机柜', '所占U数', '经办人', '来源', '入库日期'];
    var sample = ['DEMO-001', '示例交换机', '华为', 'S5720-28P', 'SN-DEMO-001', '交换机', '在用',
                  'A机房', '01柜', '1,2', '张三', '采购', '2026-12-02'];
    ASSET_COLUMNS.forEach(function (c) {
      header.push(c.name);
      sample.push(c.type === 'select' ? ((c.options || [])[0] || '') : '示例值');
    });
    var ws = XLSX.utils.aoa_to_sheet([header, sample]);
    ws['!cols'] = header.map(function (h) { return { wch: Math.max(12, h.length * 2 + 4) }; });
    var wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '资产导入');
    XLSX.writeFile(wb, '资产批量导入模板.xlsx');
  }
  function openImportModal() {
    if (!canOperate()) { alert('示例台账为只读，不能导入'); return; }
    resetImport();
    $('importModal').classList.add('show');
  }
  function closeImportModal() { $('importModal').classList.remove('show'); }

  function parseImportFile(file) {
    if (typeof XLSX === 'undefined') { alert('Excel 库未加载，请刷新页面'); return; }
    var reader = new FileReader();
    reader.onload = function (e) {
      try {
        var readOpts = { type: 'array' };
        if (/\.csv$/i.test(file.name)) readOpts.codepage = 65001;
        var wb = XLSX.read(new Uint8Array(e.target.result), readOpts);
        var ws = wb.Sheets[wb.SheetNames[0]];
        var aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false });
        if (!aoa.length) { alert('文件为空'); return; }
        var headers = aoa[0].map(function (h, i) {
          return String(h || '').trim() || ('列' + (i + 1));
        });
        var rows = [];
        for (var i = 1; i < aoa.length; i++) {
          var obj = {};
          var any = false;
          headers.forEach(function (h, j) {
            obj[h] = String(aoa[i][j] == null ? '' : aoa[i][j]).trim();
            if (obj[h]) any = true;
          });
          if (any) rows.push(obj);
        }
        if (!rows.length) { alert('文件没有数据行'); return; }
        importState = { headers: headers, rows: rows, map: {}, previewDone: false,
          conflicts: [], overwrite: false, finished: false };
        autoMapImport();
        renderImportMap();
        renderImportPreview();
        $('impFileInfo').textContent = '已读取：' + file.name + '（' + rows.length + ' 行 / ' + headers.length + ' 列）';
        $('impFileInfo').className = 'io-msg ok';
        $('impMapArea').classList.remove('hidden');
        $('impPreviewArea').classList.remove('hidden');
        // 提交按钮状态由 renderImportPreview 根据校验结果决定
      } catch (err) {
        $('impFileInfo').textContent = '解析失败：' + (err && err.message ? err.message : err);
        $('impFileInfo').className = 'io-msg err';
        $('impFileInfo').classList.remove('hidden');
      }
    };
    reader.onerror = function () { alert('文件读取失败'); };
    reader.readAsArrayBuffer(file);
  }

  /* 按列名自动匹配目标字段（完全相等 > 包含） */
  function autoMapImport() {
    var targets = importTargetList();
    importState.map = {};
    importState.headers.forEach(function (h) {
      var hit = null;
      targets.forEach(function (t) {
        if (h === t.label) hit = t.key;
        else if (!hit && h.indexOf(t.label) >= 0) hit = t.key;
      });
      if (hit) importState.map[hit] = h;
    });
  }

  function renderImportMap() {
    var host = $('impMap');
    host.innerHTML = importTargetList().map(function (t) {
      var selected = importState.map[t.key] || '';
      return '<div class="fld"><label>' + esc(t.label) + (t.custom ? ' <span class="hint">（自定义）</span>' : '') +
        (t.required ? ' <span class="req">*</span>' : '') + '</label>' +
        '<select data-map="' + esc(t.key) + '"><option value="">— 不导入 —</option>' +
        importState.headers.map(function (h) {
          return '<option value="' + esc(h) + '"' + (h === selected ? ' selected' : '') + '>' + esc(h) + '</option>';
        }).join('') + '</select></div>';
    }).join('');
    host.querySelectorAll('[data-map]').forEach(function (sel) {
      sel.addEventListener('change', function () {
        importState.map[sel.dataset.map] = sel.value;
        invalidateImportPreview();
        renderImportPreview();
      });
    });
  }

  function mappedRow(row) {
    var out = { custom: {} };
    importTargetList().forEach(function (t) {
      var src = importState.map[t.key];
      var val = src ? String(row[src] || '').trim() : '';
      if (t.custom) out.custom[t.name] = val;
      else out[t.key] = val;
    });
    return out;
  }
  function validateImport() {
    var mapped = importState.rows.map(mappedRow);
    var errs = [];
    var nameCol = importState.map['name'];
    if (!nameCol) errs.push('必须映射「资产名称」列');
    if (nameCol) {
      mapped.forEach(function (m, i) {
        if (!m.name) errs.push('第 ' + (i + 2) + ' 行资产名称为空');
      });
    }
    // 文件内编码重复检查；台账已有编码交给服务端预检并提示覆盖/跳过
    var seen = {};
    mapped.forEach(function (m, i) {
      if (!m.code) return;
      if (seen[m.code]) errs.push('第 ' + (i + 2) + ' 行编码重复：' + m.code);
      seen[m.code] = true;
    });
    return { mapped: mapped, errors: errs };
  }
  function renderImportPreview() {
    var result = validateImport();
    var preview = $('impPreview');
    var cols = importTargetList().filter(function (t) { return importState.map[t.key]; });
    var head = cols.map(function (t) { return '<th>' + esc(t.label) + '</th>'; }).join('');
    var body = importState.rows.slice(0, 5).map(function (row) {
      var m = mappedRow(row);
      return '<tr>' + cols.map(function (t) { return '<td>' + esc(importFieldValue(m, t) || '—') + '</td>'; }).join('') + '</tr>';
    }).join('');
    preview.innerHTML = '<table><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table>';
    var sum = $('impSummary');
    if (result.errors.length) {
      sum.className = 'io-msg err';
      sum.innerHTML = '校验发现 ' + result.errors.length + ' 个问题：<br>' +
        result.errors.slice(0, 5).map(esc).join('<br>') + (result.errors.length > 5 ? '<br>…' : '');
      var canPartial = currentImportMode() === 'partial';
      $('impSubmit').disabled = !canPartial;
      $('impSubmit').textContent = canPartial ? '校验正确行' : '请修复问题';
    } else {
      sum.className = 'io-msg ok';
      sum.textContent = '本地校验通过：共 ' + result.mapped.length + ' 行，点击「校验并预览」检查已有编码与数据问题。';
      $('impSubmit').disabled = false;
      $('impSubmit').textContent = '校验并预览';
    }
  }
  function importMappedRows() {
    var result = validateImport();
    return result.mapped.map(function (m, i) { m._row = i + 2; return m; });
  }
  function currentImportMode() {
    var node = document.querySelector('input[name="impMode"]:checked');
    return node ? node.value : 'atomic';
  }
  function importErrorsHtml(errors) {
    return (errors || []).map(function (e) {
      return '<div>第 ' + esc(e.row) + ' 行 · ' + esc(e.code || '—') + ' · ' +
        esc(e.name || '—') + '：' + esc(e.reason || '未知错误') + '</div>';
    }).join('<br>');
  }
  function showImportResult(data, title) {
    var s = data.summary || {};
    var html = '<b>' + esc(title) + '</b><br>新增 ' + (s.created || 0) + ' 条，更新 ' +
      (s.updated || 0) + ' 条，跳过 ' + (s.skipped || 0) + ' 条，失败 ' + (s.errors || 0) + ' 条。';
    if (data.errors && data.errors.length) {
      html += '<div style="max-height:180px;overflow:auto;margin-top:8px;">' +
        importErrorsHtml(data.errors) + '</div>';
    }
    $('impResultArea').innerHTML = html;
    $('impResultArea').className = 'io-msg ' + (data.errors && data.errors.length ? 'err' : 'ok');
    $('impResultArea').classList.remove('hidden');
  }
  async function previewImport() {
    var local = validateImport();
    if (local.errors.length) {
      $('impSummary').className = 'io-msg err';
      $('impSummary').innerHTML = importErrorsHtml(local.errors.map(function (x) {
        return { row: '', code: '', name: '', reason: x };
      }));
      if (currentImportMode() !== 'partial') return;
    }
    var rows = importMappedRows();
    $('impSubmit').disabled = true;
    try {
      var d = await api('/api/assets/import/preview', { method: 'POST', body: { rows: rows } });
      $('impOptionsArea').classList.remove('hidden');
      $('impResultArea').classList.add('hidden');
      var hasErrors = !!(d.errors && d.errors.length);
      importState.previewHasErrors = hasErrors;
      if (hasErrors) {
        $('impSummary').className = 'io-msg err';
        $('impSummary').innerHTML = '<b>预检发现 ' + d.errors.length + ' 个问题：</b><br>' +
          importErrorsHtml(d.errors);
        if (currentImportMode() !== 'partial') {
          importState.previewDone = false;
          $('impSubmit').disabled = true;
          $('impSubmit').textContent = '请修复错误';
          return;
        }
      }
      importState.conflicts = d.conflicts || [];
      if (importState.conflicts.length) {
        $('impConflictList').innerHTML = importState.conflicts.map(function (c) {
          return '<div>第 ' + esc(c.row) + ' 行：' + esc(c.code) + ' · ' + esc(c.name) +
            '（当前所属：' + esc(c.owner || '—') + '）</div>';
        }).join('');
        $('impConflictArea').classList.remove('hidden');
        importState.previewDone = false;
        $('impSubmit').disabled = true;
        $('impSubmit').textContent = '请选择覆盖方式';
        if (!hasErrors) {
          $('impSummary').className = 'io-msg err';
          $('impSummary').textContent = '发现 ' + importState.conflicts.length + ' 个已有编码，请选择覆盖或跳过。';
        }
      } else {
        $('impConflictArea').classList.add('hidden');
        importState.overwrite = false;
        importState.previewDone = true;
        $('impSubmit').disabled = false;
        $('impSubmit').textContent = hasErrors ? '导入正确行' : '确认导入';
        if (!hasErrors) {
          $('impSummary').className = 'io-msg ok';
          $('impSummary').textContent = '预检通过：共 ' + rows.length + ' 行，可开始导入。';
        }
      }
    } catch (e) {
      $('impSummary').className = 'io-msg err';
      $('impSummary').textContent = '预检失败：' + e.message;
    } finally {
      if (!importState.conflicts.length && importState.previewDone) $('impSubmit').disabled = false;
    }
  }
  function chooseImportOverwrite(overwrite) {
    importState.overwrite = overwrite;
    importState.previewDone = true;
    $('impConflictArea').classList.add('hidden');
    $('impSubmit').disabled = false;
    $('impSubmit').textContent = importState.previewHasErrors ? '导入正确行' : '确认导入';
    $('impSummary').className = 'io-msg ok';
    $('impSummary').textContent = (overwrite
      ? '已选择覆盖已有编码，空白列保留原值，变更会写入全生命周期。'
      : '已选择跳过已有编码，仅导入新资产。') +
      (importState.previewHasErrors ? ' 错误行将进入结果报告。' : '');
  }
  async function commitImport() {
    var rows = importMappedRows();
    var modeNode = document.querySelector('input[name="impMode"]:checked');
    var mode = modeNode ? modeNode.value : 'atomic';
    $('impSubmit').disabled = true;
    try {
      var d = await api('/api/assets/import', { method: 'POST', body: {
        rows: rows, overwrite: importState.overwrite, mode: mode
      }});
      await bootstrap(); await loadCabling();
      state.view = 'my'; state.page = 1; state.selected = {}; state.filters = {};
      $('ledgerSel').value = 'my';
      renderMyLedgerCard(); renderTable();
      if (d.errors && d.errors.length) {
        importState.finished = true;
        showImportResult(d, '导入完成，但部分行失败（' + (mode === 'atomic' ? '整批回滚' : '部分导入') + '）');
        $('impSubmit').textContent = '关闭';
        $('impSubmit').disabled = false;
      } else {
        closeImportModal();
        alert('批量导入完成：新增 ' + d.summary.created + ' 条，更新 ' + d.summary.updated +
          ' 条，跳过 ' + d.summary.skipped + ' 条');
      }
    } catch (e) {
      var data = e.data || {};
      importState.finished = true;
      showImportResult({ summary: data.summary || { errors: (data.errors || []).length },
        errors: data.errors || [] }, '导入失败：' + e.message);
      $('impSubmit').textContent = '关闭';
      $('impSubmit').disabled = false;
    }
  }
  async function submitImport() {
    if (importState.finished) { closeImportModal(); return; }
    if (!importState.previewDone) { await previewImport(); return; }
    await commitImport();
  }

  function exportColumns() {
    return state.cols.slice();
  }
  function exportRowsFor(scope) {
    if (scope === 'selected') {
      var codes = selectedCodes();
      return assetsOf(simUser).filter(function (a) { return codes.indexOf(a.code) >= 0; });
    }
    if (scope === 'filtered') return applyFilters(assetsOf(simUser));
    return assetsOf(simUser).slice();
  }
  function openExportModal() {
    if (!canOperate()) { alert('示例台账为只读，不能导出'); return; }
    var sel = $('expScope');
    sel.value = selectedCodes().length ? 'selected' : 'all';
    updateExportInfo();
    $('exportModal').classList.add('show');
  }
  function closeExportModal() { $('exportModal').classList.remove('show'); }
  function updateExportInfo() {
    var scope = $('expScope').value;
    var rows = exportRowsFor(scope);
    $('expInfo').textContent = '将导出 ' + rows.length + ' 条资产（' +
      ({ all: '全部资产', filtered: '当前筛选结果', selected: '已勾选资产' })[scope] + '）';
  }
  function doExport() {
    if (typeof XLSX === 'undefined') { alert('Excel 库未加载，请刷新页面'); return; }
    var scope = $('expScope').value;
    var rows = exportRowsFor(scope);
    if (!rows.length) { alert('没有可导出的资产'); return; }
    var cols = exportColumns();
    var aoa = [cols.map(columnLabel)];
    rows.forEach(function (r) {
      aoa.push(cols.map(function (c) { var v = displayCellValue(r, c); return v === '—' ? '' : v; }));
    });
    var ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = cols.map(function (c) { return { wch: Math.max(12, columnLabel(c).length * 2 + 4) }; });
    var wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '资产台账');
    var safe = String(simUser).replace(/[\\/:*?"<>|]/g, '_');
    XLSX.writeFile(wb, safe + '-资产台账.xlsx');
    closeExportModal();
  }

  /* ---------- 批量操作 ---------- */
  var BATCH_EDIT_FIELDS = [
    { key: 'name', label: '资产名称' }, { key: 'type', label: '资产类型', type: 'loc' },
    { key: 'model', label: '型号', type: 'model' }, { key: 'serial_no', label: '序列号' },
    { key: 'org_id', label: '所属组织', type: 'org' },
    { key: 'in_type', label: '入库类型' }, { key: 'room', label: '机房', type: 'loc' },
    { key: 'cabinet', label: '机柜', type: 'loc' }, { key: 'u_count', label: '所占U数', type: 'umulti' },
    { key: 'operator', label: '经办人' }, { key: 'source', label: '来源 / 供应商' },
    { key: 'date', label: '入库日期' }, { key: 'status', label: '设备状态', type: 'status' }
  ];
  function batchFieldHtml(f) {
    var ctrl;
    if (f.type === 'org') {
      ctrl = '<select data-batch-val="' + esc(f.key) + '">' + orgOptionHtml(null) + '</select>';
    } else if (f.type === 'model') {
      ctrl = '<div id="batchModelBox"></div>';
    } else if (f.type === 'loc') {
      ctrl = '<select data-batch-val="' + esc(f.key) + '">' + locOptionsHtml(f.key, '', true) + '</select>';
    } else if (f.type === 'umulti') {
      ctrl = '<select multiple size="6" data-batch-val="' + esc(f.key) + '">' + uOptionsHtml('') + '</select>';
    } else if (f.type === 'status') {
      ctrl = '<select data-batch-val="' + esc(f.key) + '">' + locOptionsHtml('status', '', true) + '</select>';
    } else if (f.type === 'customSelect') {
      ctrl = '<select data-batch-val="' + esc(f.key) + '">' +
        (f.options || []).map(function (o) {
          return '<option value="' + esc(o) + '">' + esc(o) + '</option>';
        }).join('') + '</select>';
    } else {
      ctrl = '<input type="text" data-batch-val="' + esc(f.key) + '">';
    }
    var hint = f.type === 'umulti' ? '（按住 Ctrl 可多选）' : '';
    return '<div class="fld"><label><input type="checkbox" data-batch-on="' + esc(f.key) + '"> ' +
      esc(f.label) + '</label>' + hint + ctrl + '</div>';
  }
  function openBatchEditModal() {
    var codes = selectedCodes();
    if (!codes.length) { alert('请先勾选要修改的资产'); return; }
    $('batchEditCount').textContent = codes.length;
    var html = BATCH_EDIT_FIELDS.map(batchFieldHtml).join('');
    ASSET_COLUMNS.forEach(function (c) {
      html += batchFieldHtml({ key: c.name, label: c.name,
        type: c.type === 'select' ? 'customSelect' : 'text', options: c.options });
    });
    $('batchEditFields').innerHTML = html;
    bindModelPicker('batch', null, 'batchModelBox');
    $('batchEditModal').classList.add('show');
  }
  function closeBatchEditModal() { $('batchEditModal').classList.remove('show'); }
  async function submitBatchEdit() {
    var codes = selectedCodes();
    if (!codes.length) { alert('请先勾选要修改的资产'); return; }
    var fields = {}, custom = {}, invalid = false;
    Array.prototype.forEach.call($('batchEditFields').querySelectorAll('[data-batch-on]'), function (cb) {
      if (!cb.checked || invalid) return;
      var key = cb.dataset.batchOn;
      if (key === 'model') {
        var mp = getModelPicker('batch');
        if (!mp.id) { alert('字段「型号」已勾选但未选择型号'); invalid = true; return; }
        fields['model_id'] = mp.id;
        return;
      }
      var el = $('batchEditFields').querySelector('[data-batch-val="' + key + '"]');
      var v = el && el.multiple ? getMultiValues(el) : String(el ? el.value : '').trim();
      if (!v) { alert('字段「' + key + '」已勾选但未填写值'); invalid = true; return; }
      var col = ASSET_COLUMNS.filter(function (c) { return c.name === key; })[0];
      if (col) custom[key] = v; else fields[key] = v;
    });
    if (invalid) return;
    if (!Object.keys(fields).length && !Object.keys(custom).length) {
      alert('请至少勾选并填写一个字段'); return;
    }
    if (!confirm('确定修改选中的 ' + codes.length + ' 项资产？')) return;
    try {
      var r = await api('/api/assets/batch-update', { method: 'POST',
        body: { codes: codes, fields: fields, custom: custom } });
      await bootstrap(); renderMyLedgerCard(); renderTable(); clearSelection(); closeBatchEditModal();
      alert('已修改 ' + r.updated + ' 项资产' + (r.failed.length ? '，' + r.failed.length + ' 项跳过' : ''));
    } catch (e) { alert('修改失败：' + e.message); }
  }

  async function batchDelete() {
    var all = selectedCodes();
    if (!all.length) { alert('请先勾选要删除的资产'); return; }
    var codes = selectedOwnCodes();
    if (!codes.length) { alert('只有自己名下的资产可以删除'); return; }
    if (codes.length < all.length) alert('其中 ' + (all.length - codes.length) + ' 项不是你名下，已跳过');
    if (!confirm('确定删除选中的 ' + codes.length + ' 项资产？')) return;
    try {
      var r = await api('/api/assets/batch-delete', { method: 'POST', body: { codes: codes } });
      await bootstrap(); clearSelection(); renderMyLedgerCard(); renderTable();
      alert('已删除 ' + r.deleted + ' 项资产');
    } catch (e) { alert('删除失败：' + e.message); }
  }

  function openBatchOutModal() {
    if (!canOperate()) { alert('示例台账为只读，不能出库'); return; }
    var all = selectedCodes();
    if (!all.length) { alert('请先勾选要出库的资产'); return; }
    var codes = selectedOwnCodes();
    if (!codes.length) { alert('只有自己名下的资产可以出库'); return; }
    if (codes.length < all.length) alert('其中 ' + (all.length - codes.length) + ' 项不是你名下，已跳过');
    var picked = myOwnAssets().filter(function (a) { return codes.indexOf(a.code) >= 0; });
    $('batchOutInfo').textContent = '已选 ' + picked.length + ' 项资产，将生成 ' + picked.length +
      ' 张待接收单：' + picked.slice(0, 5).map(function (a) { return a.code; }).join('、') +
      (picked.length > 5 ? ' 等' : '');
    resetUserPicker('batchOut', '请选择接收方（可搜索）');
    $('batchOutToOrg').value = '';
    $('batchOutOperator').value = simUser;
    $('batchOutDate').value = nowDate();
    $('batchOutNote').value = '';
    batchOutFiles = [];
    $('batchOutFileList').innerHTML = '';
    $('batchOutFiles').value = '';
    $('batchOutModal').classList.add('show');
  }
  function closeBatchOutModal() { $('batchOutModal').classList.remove('show'); }
  async function submitBatchOut() {
    var toUser = $('batchOutToUser').value;
    if (!toUser) { alert('请选择接收方'); return; }
    var codes = selectedCodes();
    if (!codes.length) { alert('没有可出库的资产'); return; }
    try {
      var r = await api('/api/shipments', { method: 'POST', body: {
        codes: codes, to_user: toUser, to_org: orgOf(toUser),
        operator: $('batchOutOperator').value.trim() || simUser,
        date: $('batchOutDate').value.trim() || nowDate(), note: $('batchOutNote').value.trim()
      }});
      await bootstrap(); clearSelection(); renderMyLedgerCard(); updateBadges(); closeBatchOutModal();
      alert('已批量出库 ' + r.created.length + ' 项，生成待接收单发给 ' + toUser);
    } catch (e) { alert('批量出库失败：' + e.message); }
  }

  function outAssetText(a) {
    return [a.code, a.name, a.model, a.type, a.room, a.cabinet].join(' ').toLowerCase();
  }
  function outAssetLabel(a) {
    return a.code + ' · ' + a.name + (a.model ? ' · ' + a.model : '');
  }
  function showOutAssetMenu() {
    var box = $('outAssetPicker');
    var input = $('outAssetSearch');
    var menu = box.querySelector('.pp-menu');
    var kw = String(input.value || '').trim().toLowerCase();
    var list = myOwnAssets().filter(function (a) { return !kw || outAssetText(a).indexOf(kw) >= 0; });
    menu.innerHTML = list.length
      ? list.slice(0, 80).map(function (a) {
          return '<div class="pp-item" data-out-asset="' + esc(a.code) + '">' + esc(outAssetLabel(a)) + '</div>';
        }).join('') + (list.length > 80 ? '<div class="pp-more">仅显示前 80 条，请继续输入缩小范围</div>' : '')
      : '<div class="pp-empty">没有匹配的资产</div>';
    menu.classList.remove('hidden');
  }
  function fillOutAssetSelect() {
    $('outAsset').value = '';
    $('outAssetSearch').value = '';
    $('outAssetPicker').querySelector('.pp-menu').classList.add('hidden');
  }
  function fillOutUserSelect() {
    resetUserPicker('out', '请选择接收方（可搜索）');
    $('outToOrg').value = '';
  }
  function renderOutMyShips() {
    var host = $('outMyShipList');
    if (!host) return;
    var list = sentBy(simUser);
    if (!list.length) { host.innerHTML = '<div class="ship-empty">你还没有发出过单据</div>'; return; }
    host.innerHTML = list.map(function (s) {
      var done = s.status === 'received';
      return '<div class="ship-card' + (done ? ' done' : '') + '">' +
        '<div class="sc-t"><span class="tag ' + (done ? 'tag-green' : 'tag-amber') + '">' + (done ? '已接收' : '待接收') + '</span>' +
        esc(s.code) + ' · ' + esc(s.name) + '</div>' +
        '<div class="sc-m">发给：' + esc(s.toUser) + ' / ' + esc(s.toOrg || '默认组织') +
        '　发出：' + esc(s.date) + (s.serialNo ? '　序列号：' + esc(s.serialNo) : '') +
        (done ? '　接收人：' + esc(s.receivedBy || '') : '') + esc(attachSummary(s.attachments)) + '</div></div>';
    }).join('');
  }
  function initOutboundForm() {
    fillOutAssetSelect();
    fillOutUserSelect();
    $('outOperator').value = simUser;
    $('outDate').value = nowDate();
    $('outNote').value = '';
    outFiles = [];
    $('outFiles').value = '';
    var own = 0;
    assetsOf(simUser).forEach(function (a) { own = Math.max(own, (a.files || []).length); });
    $('outFileList').innerHTML = own
      ? '<div class="file-item">ℹ️ 所选资产已有附件（最多 ' + own + ' 个）将自动随单同步给接收方</div>'
      : '';
    renderOutMyShips();
  }
  function openOutModal() { openInModal('out'); }
  function closeOutModal() { closeInModal(); }

  async function submitOutbound() {
    var code = $('outAsset').value;
    var toUser = $('outToUser').value;
    if (!code || !toUser) { alert('请选择资产和接收方'); return; }
    try {
      var r = await api('/api/shipments', { method: 'POST', body: {
        code: code, to_user: toUser, to_org: orgOf(toUser),
        operator: $('outOperator').value.trim() || simUser,
        date: $('outDate').value.trim() || nowDate(), note: $('outNote').value.trim()
      }});
      await bootstrap(); renderMyLedgerCard(); renderTable(); renderOutMyShips(); updateBadges(); closeOutModal();
      alert('出库成功，已生成待接收单给 ' + toUser);
    } catch (e) { alert('出库失败：' + e.message); }
  }

  /* ---------- 事件绑定 ---------- */
  function bind() {
    bindModelPicker('inPur', null, 'inPurModelBox');
    bindModelPicker('inRec', null, 'inRecModelBox');
    bindModelPicker('gen', null, 'genModelBox');
    bindModelPicker('tpl', null, 'tplModelBox');
    $('maClose').addEventListener('click', function () { $('modelAddModal').classList.remove('show'); });
    $('maCancel').addEventListener('click', function () { $('modelAddModal').classList.remove('show'); });
    $('maSave').addEventListener('click', submitModelAdd);
    initUserPicker('out', 'outUserPicker', 'outToUserBtn', 'outToUser',
      'outToUserPanel', 'outToUserSearch', 'outToUserTree');
    initUserPicker('batchOut', 'batchOutUserPicker', 'batchOutToUserBtn', 'batchOutToUser',
      'batchOutToUserPanel', 'batchOutToUserSearch', 'batchOutToUserTree');
    document.addEventListener('click', function (e) {
      Object.keys(userPickers).forEach(function (k) {
        $(userPickers[k].panelId).classList.add('hidden');
        $(userPickers[k].wrapId).classList.remove('open');
      });
      if (!e.target.closest('#outAssetPicker')) {
        $('outAssetPicker').querySelector('.pp-menu').classList.add('hidden');
      }
    });
    // 二维码标签
    $('editQrLabel').addEventListener('click', function () {
      if (!editingCode) return;
      var asset = null;
      assetsOf(simUser).forEach(function (a) { if (a.code === editingCode) asset = a; });
      if (asset) openQrLabelModal([asset]);
    });
    $('btnBatchPrintQr').addEventListener('click', function () {
      var codes = selectedCodes();
      var picked = assetsOf(simUser).filter(function (a) { return codes.indexOf(a.code) >= 0; });
      openQrLabelModal(picked);
    });
    $('qrClose').addEventListener('click', closeQrLabelModal);
    $('qrCancel').addEventListener('click', closeQrLabelModal);
    $('qrPrint').addEventListener('click', doQrPrint);
    $('qrPaper').addEventListener('change', function () {
      $('qrPaperCustom').style.display = this.value === 'custom' ? '' : 'none';
      refreshQrPreview();
    });
    $('qrLabelPreset').addEventListener('change', function () {
      $('qrLabelCustom').style.display = this.value === 'custom' ? '' : 'none';
      refreshQrPreview();
    });
    ['qrTitle', 'qrPaperW', 'qrPaperH', 'qrLabelW', 'qrLabelH'].forEach(function (id) {
      $(id).addEventListener('input', refreshQrPreview);
    });
    $('qrFields').addEventListener('change', refreshQrPreview);
    // 批量导入 / 导出
    $('btnImport').addEventListener('click', openImportModal);
    $('btnExport').addEventListener('click', openExportModal);
    $('impDownloadTpl').addEventListener('click', downloadAssetImportTpl);
    $('impOverwrite').addEventListener('click', function () { chooseImportOverwrite(true); });
    $('impSkip').addEventListener('click', function () { chooseImportOverwrite(false); });
    document.querySelectorAll('input[name="impMode"]').forEach(function (r) {
      r.addEventListener('change', function () {
        if (importState.previewHasErrors) {
          var partial = currentImportMode() === 'partial';
          importState.previewDone = partial;
          $('impSubmit').disabled = !partial;
          $('impSubmit').textContent = partial ? '导入正确行' : '请修复错误';
        } else {
          renderImportPreview();
        }
      });
    });
    $('impClose').addEventListener('click', closeImportModal);
    $('impCancel').addEventListener('click', closeImportModal);
    $('impDrop').addEventListener('click', function () { $('impFile').click(); });
    $('impFile').addEventListener('change', function () {
      if (this.files && this.files[0]) parseImportFile(this.files[0]);
    });
    ['dragenter', 'dragover'].forEach(function (ev) {
      $('impDrop').addEventListener(ev, function (e) { e.preventDefault(); this.style.borderColor = 'var(--a-primary)'; });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      $('impDrop').addEventListener(ev, function (e) { e.preventDefault(); this.style.borderColor = ''; });
    });
    $('impDrop').addEventListener('drop', function (e) {
      if (e.dataTransfer.files && e.dataTransfer.files[0]) parseImportFile(e.dataTransfer.files[0]);
    });
    $('impSubmit').addEventListener('click', submitImport);
    $('expClose').addEventListener('click', closeExportModal);
    $('expCancel').addEventListener('click', closeExportModal);
    $('expScope').addEventListener('change', updateExportInfo);
    $('expSubmit').addEventListener('click', doExport);
    // 列筛选面板
    $('fpClose').addEventListener('click', closeFilterPanel);
    $('fpApply').addEventListener('click', applyFilterFromPanel);
    $('fpReset').addEventListener('click', resetColumnFilter);
    $('btnClearFilters').addEventListener('click', clearAllFilters);
    document.addEventListener('click', function (e) {
      if (!$('filterPanel').classList.contains('hidden') &&
          !e.target.closest('#filterPanel') && !e.target.closest('.filter-btn')) {
        closeFilterPanel();
      }
    });
    $('colCfgToggle').addEventListener('click', function () { $('colCfg').classList.toggle('hidden'); });
    // 主视图切换
    document.querySelectorAll('#mainTabs .mt').forEach(function (b) {
      b.addEventListener('click', function () { showMainView(b.dataset.main); });
    });
    $('cbBack').addEventListener('click', function () { cablingFocusCode = null; showMainView('assets'); });
    $('cbFocusBack').addEventListener('click', function () { cablingFocusCode = null; showMainView('assets'); });
    document.querySelectorAll('#editTabs .et').forEach(function (b) {
      b.addEventListener('click', function () { showEditPage(b.dataset.editPage); });
    });
    $('editOpenCabling').addEventListener('click', function () {
      cablingFocusCode = editingCode;
      closeEditModal();
      showMainView('cabling');
    });
    // 接线表
    $('cbAddLink').addEventListener('click', openLinkModal);
    $('cbRefresh').addEventListener('click', function () { loadCabling(); });
    $('cbGenPorts').addEventListener('click', openGenPortsModal);
    $('cbAddPort').addEventListener('click', openPortModal);
    $('cbTplCfg').addEventListener('click', openTplCfgModal);
    $('portClose').addEventListener('click', function () { $('portModal').classList.remove('show'); });
    $('portCancel').addEventListener('click', function () { $('portModal').classList.remove('show'); });
    $('portSave').addEventListener('click', submitPort);
    $('linkClose').addEventListener('click', function () { $('linkModal').classList.remove('show'); });
    $('linkCancel').addEventListener('click', function () { $('linkModal').classList.remove('show'); });
    $('linkSave').addEventListener('click', submitLink);
    $('linkFromAsset').addEventListener('change', function () { fillCbPortSelect('linkFromPort', this.value); });
    $('linkToAsset').addEventListener('change', function () { fillCbPortSelect('linkToPort', this.value); });
    $('cbLinks').addEventListener('click', async function (e) {
      var b = e.target.closest('button[data-cb-del]');
      if (!b) return;
      if (!confirm('确定断开这条连接？')) return;
      try {
        await api('/api/cabling/links/' + b.dataset.cbDel, { method: 'DELETE' });
        await loadCabling(); renderTable();
        if (editingCode) renderEditPorts();
      } catch (err) { alert('断开失败：' + err.message); }
    });
    $('genClose').addEventListener('click', function () { $('genPortsModal').classList.remove('show'); });
    $('genCancel').addEventListener('click', function () { $('genPortsModal').classList.remove('show'); });
    $('genSave').addEventListener('click', submitGenPorts);
    $('tplClose').addEventListener('click', function () { $('tplCfgModal').classList.remove('show'); });
    $('tplDone').addEventListener('click', function () { $('tplCfgModal').classList.remove('show'); });
    $('tplAdd').addEventListener('click', addTpl);
    $('tplImpDownload').addEventListener('click', downloadModelImportTpl);
    $('tplImpPick').addEventListener('click', function () { $('tplImpFile').click(); });
    $('tplImpFile').addEventListener('change', function () {
      if (this.files && this.files[0]) submitModelImport(this.files[0]);
      this.value = '';
    });
    $('tplList').addEventListener('click', async function (e) {
      var b = e.target.closest('button[data-tpl-del]');
      if (!b) return;
      try {
        await api('/api/cabling/templates/' + b.dataset.tplDel, { method: 'DELETE' });
        await loadCabling(); renderTplList();
      } catch (err) { alert('删除失败：' + err.message); }
    });
    document.addEventListener('click', function (e) {
      var b = e.target.closest('[data-loc-cfg]');
      if (b) openLocCfgModal(b.dataset.locCfg);
    });
    $('locCfgClose').addEventListener('click', function () { $('locCfgModal').classList.remove('show'); });
    $('locCfgDone').addEventListener('click', function () { $('locCfgModal').classList.remove('show'); });
    $('locCfgAdd').addEventListener('click', async function () {
      var v = $('locNewValue').value.trim();
      if (!v) { alert('请填写选项值'); return; }
      try {
        await api('/api/assets/location-options', { method: 'POST', body: {
          kind: locCfgKind, value: v, global: $('locGlobal').checked
        } });
        $('locNewValue').value = '';
        await reloadLocationOptions();
      } catch (e) { alert('添加失败：' + e.message); }
    });
    $('locCfgList').addEventListener('click', async function (e) {
      var b = e.target.closest('button[data-loc-del]');
      if (!b) return;
      try {
        await api('/api/assets/location-options/' + b.dataset.locDel, { method: 'DELETE' });
        await reloadLocationOptions();
      } catch (err) { alert('删除失败：' + err.message); }
    });
    $('fieldCfgToggle').classList.toggle('hidden', !IS_SUPER);
    $('fieldCfgToggle').addEventListener('click', function () {
      $('fieldCfgPanel').classList.toggle('hidden');
      renderFieldCfg();
    });
    $('fieldCfgList').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-fc-save]');
      if (b) saveFieldCfg(b.dataset.fcSave);
    });
    $('btnNewLedger').addEventListener('click', openNewLedgerModal);
    $('btnSyncMirror').addEventListener('click', async function () {
      try {
        var r = await api('/api/ledgers/asset-mirror/sync', { method: 'POST' });
        await loadMyLedgers();
        $('ledgerSel').value = String(r.ledger_id);
        refreshLedgerManage();
        alert('已同步 ' + r.rows + ' 条资产到专属台账');
      } catch (e) { alert('同步失败：' + e.message); }
    });
    $('nlClose').addEventListener('click', function () { $('newLedgerModal').classList.remove('show'); });
    $('nlCancel').addEventListener('click', function () { $('newLedgerModal').classList.remove('show'); });
    $('nlSave').addEventListener('click', submitNewLedger);
    $('ledgerSel').addEventListener('change', refreshLedgerManage);
    $('lmFieldsToggle').addEventListener('click', function () { $('lmFields').classList.toggle('hidden'); });
    $('lmInvite').addEventListener('click', openInviteModal);
    $('lmDelete').addEventListener('click', async function () {
      if (!currentLedgerId) return;
      if (!confirm('确定删除台账「' + $('lmName').textContent + '」？此操作不可恢复。')) return;
      try {
        await api('/api/ledgers/' + currentLedgerId, { method: 'DELETE' });
        await loadMyLedgers();
        $('ledgerSel').value = 'my';
        refreshLedgerManage();
        renderTable();
        alert('台账已删除');
      } catch (e) { alert('删除失败：' + e.message); }
    });
    $('invClose').addEventListener('click', function () { $('inviteModal').classList.remove('show'); });
    $('invCancel').addEventListener('click', function () { $('inviteModal').classList.remove('show'); });
    $('invSave').addEventListener('click', submitInvite);
    $('lmFields').addEventListener('click', async function (e) {
      var btn = e.target.closest('button[data-col-save],button[data-col-opt],button[data-col-del],#lmAddCol');
      if (!btn || !currentLedgerData) return;
      var data = currentLedgerData.data || [];
      var cids = currentLedgerData.column_ids || [];
      var opts = currentLedgerData.column_options || {};
      try {
        if (btn.id === 'lmAddCol') {
          var name = $('lmNewCol').value.trim();
          if (!name) { alert('请填写新字段名'); return; }
          data[0].push(name);
          for (var r = 1; r < data.length; r++) data[r].push('');
          cids.push(newColId());
          await saveLedgerPayload({ data: data, column_ids: cids });
        } else if (btn.dataset.colSave !== undefined) {
          var i = Number(btn.dataset.colSave);
          if (i === 0) return;
          var inp = $('lmFields').querySelector('[data-col-name="' + i + '"]');
          data[0][i] = inp.value.trim() || ('列' + (i + 1));
          await saveLedgerPayload({ data: data });
        } else if (btn.dataset.colDel !== undefined) {
          var j = Number(btn.dataset.colDel);
          if (j === 0) return;
          if (!confirm('删除字段「' + data[0][j] + '」及其所有数据？')) return;
          data[0].splice(j, 1);
          for (var k = 1; k < data.length; k++) data[k].splice(j, 1);
          cids.splice(j, 1);
          await saveLedgerPayload({ data: data, column_ids: cids });
        } else if (btn.dataset.colOpt !== undefined) {
          var n = Number(btn.dataset.colOpt);
          if (n === 0) return;
          var current = opts[cids[n]] || [];
          var raw = prompt('选项列：输入选项，逗号分隔（留空取消选项列）', current.join(','));
          if (raw === null) return;
          var arr = raw.split(/[,，]/).map(function (x) { return x.trim(); }).filter(Boolean);
          if (arr.length) opts[cids[n]] = arr; else delete opts[cids[n]];
          await saveLedgerPayload({ column_options: opts });
        }
      } catch (err) { alert('保存失败：' + err.message); }
    });
    $('previewMode').addEventListener('change', function () { state.preview = this.value; renderTable(); });
    $('pageSize').addEventListener('change', function () { state.pageSize = Number(this.value) || 10; state.page = 1; renderTable(); });
    $('applyBtn').addEventListener('click', function () {
      state.view = $('ledgerSel').value;
      state.page = 1;
      state.selected = {};
      state.filters = {};
      closeFilterPanel();
      renderTable();
    });
    $('btnInRecycle').addEventListener('click', function () { openInModal('recycle'); });
    $('outAssetPicker').addEventListener('focusin', function (e) {
      if (e.target.closest('.pp-input')) showOutAssetMenu();
    });
    $('outAssetPicker').addEventListener('input', function (e) {
      if (!e.target.closest('.pp-input')) return;
      $('outAsset').value = '';
      showOutAssetMenu();
    });
    $('outAssetPicker').addEventListener('keydown', function (e) {
      var input = e.target.closest('.pp-input');
      if (!input) return;
      var menu = $('outAssetPicker').querySelector('.pp-menu');
      var items = Array.from(menu.querySelectorAll('.pp-item'));
      var idx = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (menu.classList.contains('hidden')) showOutAssetMenu();
        items = Array.from(menu.querySelectorAll('.pp-item'));
        if (!items.length) return;
        var next = e.key === 'ArrowDown' ? idx + 1 : idx - 1;
        if (next < 0) next = items.length - 1;
        if (next >= items.length) next = 0;
        items.forEach(function (x) { x.classList.remove('active'); });
        items[next].classList.add('active');
        items[next].scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter') {
        var active = menu.querySelector('.pp-item.active');
        if (active) { e.preventDefault(); active.click(); }
      } else if (e.key === 'Escape') {
        menu.classList.add('hidden');
      }
    });
    $('outAssetPicker').addEventListener('click', function (e) {
      var item = e.target.closest('[data-out-asset]');
      if (!item) return;
      var asset = myOwnAssets().filter(function (a) { return a.code === item.dataset.outAsset; })[0];
      if (asset) {
        $('outAsset').value = asset.code;
        $('outAssetSearch').value = outAssetLabel(asset);
      }
      $('outAssetPicker').querySelector('.pp-menu').classList.add('hidden');
    });
    // 批量操作
    $('btnBatchEdit').addEventListener('click', openBatchEditModal);
    $('batchEditClose').addEventListener('click', closeBatchEditModal);
    $('batchEditCancel').addEventListener('click', closeBatchEditModal);
    $('batchEditSave').addEventListener('click', submitBatchEdit);
    $('btnBatchOut').addEventListener('click', openBatchOutModal);
    $('btnBatchDel').addEventListener('click', batchDelete);
    $('btnBatchClear').addEventListener('click', clearSelection);
    $('batchOutToUser').addEventListener('change', function () {
      $('batchOutToOrg').value = orgOf(this.value) || '';
    });
    bindFileInput('batchOutFiles', 'batchOutFileList', 'batch');
    $('batchOutSubmit').addEventListener('click', submitBatchOut);
    $('batchOutCancel').addEventListener('click', closeBatchOutModal);
    $('batchOutClose').addEventListener('click', closeBatchOutModal);
    // 更新台账信息
    $('btnUserManage').addEventListener('click', openUserModal);
    $('umClose').addEventListener('click', closeUserModal);
    $('umCreate').addEventListener('click', async function () {
      try {
        await api('/api/admin/users', { method: 'POST', body: {
          username: $('umNewName').value.trim(), password: $('umNewPass').value,
          role: $('umNewRole').value, org_id: $('umNewOrg').value || null
        }});
        $('umNewName').value = ''; $('umNewPass').value = '';
        await loadUserList(); alert('用户已创建');
      } catch (e) { alert('创建失败：' + e.message); }
    });
    $('umOrgCreate').addEventListener('click', async function () {
      try {
        await api('/api/admin/orgs', { method: 'POST', body: { name: $('umNewOrgName').value.trim(), parent_id: null } });
        $('umNewOrgName').value = '';
        await loadOrgList(); await loadUserList(); alert('组织已创建');
      } catch (e) { alert('创建失败：' + e.message); }
    });
    $('umList').addEventListener('click', async function (e) {
      var b = e.target.closest('[data-um-approve]');
      if (b) { try { await api('/api/admin/users/' + encodeURIComponent(b.dataset.umApprove) + '/approve', { method: 'POST' }); await loadUserList(); } catch (err) { alert(err.message); } return; }
      var d = e.target.closest('[data-um-del]');
      if (d && confirm('确定删除用户 ' + d.dataset.umDel + '？')) {
        try { await api('/api/admin/users/' + encodeURIComponent(d.dataset.umDel), { method: 'DELETE' }); await loadUserList(); } catch (err) { alert(err.message); }
      }
    });
    $('umList').addEventListener('change', async function (e) {
      var role = e.target.closest('[data-um-role]');
      if (role) { try { await api('/api/admin/users/' + encodeURIComponent(role.dataset.umRole) + '/role', { method: 'PUT', body: { role: role.value } }); await loadUserList(); } catch (err) { alert(err.message); } return; }
      var org = e.target.closest('[data-um-org]');
      if (org) { try { await api('/api/admin/users/' + encodeURIComponent(org.dataset.umOrg) + '/org', { method: 'PUT', body: { org_id: org.value || null } }); await loadUserList(); } catch (err) { alert(err.message); } }
    });
    $('umOrgs').addEventListener('click', async function (e) {
      var d = e.target.closest('[data-um-orgdel]');
      if (d && confirm('确定删除该组织？')) {
        try { await api('/api/admin/orgs/' + d.dataset.umOrgdel, { method: 'DELETE' }); await loadOrgList(); await loadUserList(); } catch (err) { alert(err.message); }
      }
    });
    $('editClose').addEventListener('click', closeEditModal);
    $('editCancel').addEventListener('click', closeEditModal);
    $('editSave').addEventListener('click', saveEdit);
    $('editGenPorts').addEventListener('click', async function () {
      var m = getModelPicker('edit');
      try {
        var d = await api('/api/cabling/ports/generate', { method: 'POST', body: {
          code: editingCode, model: m.name, model_id: m.id
        } });
        await loadCabling(); renderEditPorts(); renderTable();
        alert(d.msg);
      } catch (e) { alert('生成失败：' + e.message); }
    });
    $('editAddPort').addEventListener('click', function () {
      if (!editingCode) return;
      openPortModal(editingCode);
    });
    $('editAddLink').addEventListener('click', function () {
      if (!editingCode) return;
      openLinkModal();
    });
    $('editPorts').addEventListener('change', async function (e) {
      var ip = e.target.closest('[data-ep-ip]');
      if (!ip) return;
      try {
        await api('/api/cabling/ports/' + ip.dataset.epIp, { method: 'PUT', body: { ip: ip.value } });
        await loadCabling(); renderTable();
      } catch (err) { alert('IP 保存失败：' + err.message); }
    });
    $('editPorts').addEventListener('focusin', function (e) {
      var input = e.target.closest('.pp-input');
      if (input) showPeerPortMenu(input.closest('.pp'));
    });
    $('editPorts').addEventListener('input', function (e) {
      var input = e.target.closest('.pp-input');
      if (!input) return;
      var box = input.closest('.pp');
      box.querySelector('[data-ep-target]').value = '';
      showPeerPortMenu(box);
    });
    $('editPorts').addEventListener('keydown', function (e) {
      var input = e.target.closest('.pp-input');
      if (!input) return;
      var box = input.closest('.pp');
      var menu = box.querySelector('.pp-menu');
      var items = Array.from(menu.querySelectorAll('.pp-item'));
      var idx = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (menu.classList.contains('hidden')) showPeerPortMenu(box);
        items = Array.from(menu.querySelectorAll('.pp-item'));
        if (!items.length) return;
        var next = e.key === 'ArrowDown' ? idx + 1 : idx - 1;
        if (next < 0) next = items.length - 1;
        if (next >= items.length) next = 0;
        items.forEach(function (x) { x.classList.remove('active'); });
        items[next].classList.add('active');
        items[next].scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter') {
        var active = menu.querySelector('.pp-item.active');
        if (active) { e.preventDefault(); active.click(); }
      } else if (e.key === 'Escape') {
        menu.classList.add('hidden');
      }
    });
    $('editPorts').addEventListener('click', async function (e) {
      var item = e.target.closest('[data-peer-port]');
      if (item) {
        var box = item.closest('.pp');
        var port = CABLE.ports.filter(function (p) { return String(p.id) === String(item.dataset.peerPort); })[0];
        if (port) {
          box.querySelector('.pp-input').value = peerPortLabel(port);
          box.querySelector('[data-ep-target]').value = port.id;
        }
        box.querySelector('.pp-menu').classList.add('hidden');
        return;
      }
      var btn = e.target.closest('button[data-ep-unlink],button[data-ep-link],button[data-ep-del]');
      if (!btn) return;
      try {
        if (btn.dataset.epUnlink) {
          if (!confirm('确定断开这条连接？')) return;
          await api('/api/cabling/links/' + btn.dataset.epUnlink, { method: 'DELETE' });
        } else if (btn.dataset.epLink) {
          var sel = $('editPorts').querySelector('[data-ep-target="' + btn.dataset.epLink + '"]');
          if (!sel || !sel.value) { alert('请选择对端设备端口'); return; }
          await api('/api/cabling/links', { method: 'POST', body: {
            from_port_id: Number(btn.dataset.epLink), to_port_id: Number(sel.value), note: '编辑弹窗配置'
          } });
        } else if (btn.dataset.epDel) {
          if (!confirm('确定删除该端口？')) return;
          await api('/api/cabling/ports/' + btn.dataset.epDel, { method: 'DELETE' });
        }
        await loadCabling(); renderEditPorts(); renderTable();
      } catch (err) { alert('操作失败：' + err.message); }
    });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.pp')) hidePeerPortMenus();
    });
    document.addEventListener('mouseover', function (e) {
      var item = e.target.closest('.pp-item,.tup-user');
      if (!item) return;
      item.parentElement.querySelectorAll('.hovered').forEach(function (x) { x.classList.remove('hovered'); });
      item.classList.add('hovered');
    });
    document.addEventListener('mouseout', function (e) {
      var item = e.target.closest('.pp-item,.tup-user');
      if (!item || (e.relatedTarget && item.contains(e.relatedTarget))) return;
      item.classList.remove('hovered');
    });
    $('editAttachAdd').addEventListener('click', function () { $('editAttachInput').click(); });
    $('editAttachInput').addEventListener('change', async function () {
      if (!editingCode) return;
      var files = Array.prototype.slice.call(this.files);
      if (!files.length) return;
      var hint = $('editAttachHint');
      hint.textContent = '上传中…';
      try {
        await uploadAttachments('asset', editingCode, files);
        hint.textContent = '';
        await reloadEditAttachments();
        await bootstrap();
        renderMyLedgerCard(); renderTable();
      } catch (e) { hint.textContent = ''; alert('附件上传失败：' + e.message); }
      this.value = '';
    });

    $('inGenCode').addEventListener('click', function () { $('inPurCode').value = uid(); });
    $('inPurFiles').addEventListener('change', function () {
      var files = this.files;
      pendingFiles = Array.prototype.slice.call(files);
      readFilesToAttachments(files).then(function (res) {
        renderFileList('inPurFileList', res.attachments);
        notifySkipped(res.skipped);
      });
    });
    $('inModal').querySelectorAll('.tab').forEach(function (t) {
      t.addEventListener('click', function () { openInModal(t.dataset.intab); });
    });
    $('inSubmit').addEventListener('click', submitInbound);
    $('inCancel').addEventListener('click', closeInModal);
    $('inClose').addEventListener('click', closeInModal);

    $('outToUser').addEventListener('change', function () { $('outToOrg').value = orgOf(this.value) || ''; });
    bindFileInput('outFiles', 'outFileList', 'out');

    $('drawerClose').addEventListener('click', closeDrawer);
    $('overlay').addEventListener('click', closeDrawer);
    $('drawerTabs').addEventListener('click', function (e) {
      var tab = e.target.closest('.tab');
      if (!tab) return;
      $('drawerTabs').querySelectorAll('.tab').forEach(function (t) { t.classList.remove('active'); });
      tab.classList.add('active');
      $('drawerBody').innerHTML = renderModule(tab.dataset.mod);
    });
    $('drawerBody').addEventListener('click', function (e) {
      if (e.target.classList.contains('demo-act')) {
        e.target.textContent = '已提交（Demo 不写库）'; e.target.disabled = true;
      }
    });
  }

  /* ---------- 用户管理（复用 /api/admin/*） ---------- */
  var umCtx = null;
  async function openUserModal() {
    if (!IS_ADMIN) { alert('只有管理员可以管理用户'); return; }
    try {
      umCtx = await api('/api/admin/context');
      $('umNewOrg').innerHTML = '<option value="">无组织</option>' + (umCtx.orgs || []).map(function (o) {
        return '<option value="' + o.id + '">' + esc(o.name) + '</option>';
      }).join('');
      $('umNewRole').innerHTML = (umCtx.sys_roles || []).filter(function (r) {
        return r.key !== 'super_admin' || (typeof SYS_ROLE !== 'undefined' && SYS_ROLE === 'super_admin');
      }).map(function (r) {
        return '<option value="' + r.key + '">' + esc(r.label) + '</option>';
      }).join('');
      $('userModal').classList.add('show');
      await loadUserList();
      await loadOrgList();
    } catch (e) { alert('加载用户管理失败：' + e.message); }
  }
  function closeUserModal() { $('userModal').classList.remove('show'); }
  async function loadUserList() {
    var d = await api('/api/admin/users');
    $('umPending').textContent = d.pending_count ? ('（' + d.pending_count + ' 个待审批）') : '';
    $('umList').innerHTML = (d.users || []).map(function (u) {
      var st = u.status === 'approved' ? '<span class="tag tag-green">已批准</span>' : '<span class="tag tag-amber">待审批</span>';
      var roleOpts = (umCtx.sys_roles || []).map(function (r) {
        return '<option value="' + r.key + '"' + (u.role === r.key ? ' selected' : '') + '>' + esc(r.label) + '</option>';
      }).join('');
      var orgOpts = '<option value="">无组织</option>' + (umCtx.orgs || []).map(function (o) {
        return '<option value="' + o.id + '"' + (u.org_id === o.id ? ' selected' : '') + '>' + esc(o.name) + '</option>';
      }).join('');
      return '<div class="um-row">' +
        '<span class="uname">' + esc(u.username) + '</span>' + st +
        '<select data-um-role="' + esc(u.username) + '">' + roleOpts + '</select>' +
        '<select data-um-org="' + esc(u.username) + '">' + orgOpts + '</select>' +
        '<span class="sp"></span>' +
        (u.status === 'pending' ? '<button class="btn sm" data-um-approve="' + esc(u.username) + '">批准</button>' : '') +
        '<button class="btn sm danger" data-um-del="' + esc(u.username) + '">删除</button></div>';
    }).join('');
  }
  async function loadOrgList() {
    var d = await api('/api/admin/orgs');
    $('umOrgs').innerHTML = (d.orgs || []).map(function (o) {
      return '<div class="um-row"><span class="uname">' + esc(o.name) + '</span><span class="sp"></span>' +
        '<button class="btn sm danger" data-um-orgdel="' + o.id + '">删除</button></div>';
    }).join('') || '<span class="hint">暂无组织</span>';
  }

  /* ---------- 设备接线表 ---------- */
  var CABLE = { templates: [], ports: [], links: [], stats: {}, assets: [], portTypes: [], isSuper: false, user: '', loaded: false };
  var cablingFocusCode = null;
  async function loadCabling() {
    try {
      var d = await api('/api/cabling/bootstrap');
      CABLE.loaded = true;
      VENDORS = d.vendors || VENDORS; MODELS = d.models || MODELS;
      CABLE.templates = d.templates || [];
      CABLE.ports = d.ports || [];
      CABLE.links = d.links || [];
      CABLE.stats = d.stats || {};
      CABLE.assets = d.assets || [];
      CABLE.portTypes = d.portTypes || [];
      CABLE.isSuper = !!d.is_super;
      CABLE.user = d.user || '';
      renderCabling();
    } catch (e) {
      $('cbLinks').innerHTML = '<div class="cb-empty">加载失败：' + esc(e.message) + '</div>';
    }
  }
  function showMainView(name) {
    var isCab = name === 'cabling';
    $('mainAssets').classList.toggle('hidden', isCab);
    $('mainCabling').classList.toggle('hidden', !isCab);
    document.querySelectorAll('#mainTabs .mt').forEach(function (x) {
      x.classList.toggle('active', x.dataset.main === name);
    });
    if (isCab) loadCabling();
  }
  function cableAssetInfo(code) {
    return CABLE.assets.filter(function (a) { return a.code === code; })[0] || null;
  }
  /* 连接两端的详情卡：资产ID、名称、型号、网口、IP、组织、经办人 */
  function cableEndHtml(l, side, isFocus, isSelf) {
    var code = side === 'from' ? l.from_code : l.to_code;
    var name = side === 'from' ? l.from_name : l.to_name;
    var port = side === 'from' ? l.from_port : l.to_port;
    var ip = side === 'from' ? l.from_ip : l.to_ip;
    var a = cableAssetInfo(code);
    var model = (a && a.model) || (side === 'from' ? l.from_model : l.to_model) || '—';
    var org = (a && a.org) || (side === 'from' ? l.from_org : l.to_org) || '—';
    var op = (a && a.operator) || (side === 'from' ? l.from_operator : l.to_operator) || '—';
    var tag = isFocus ? (isSelf ? '<span class="cb-port">本端</span> ' : '<span class="cb-port">对端</span> ') : '';
    return '<span class="cb-end">' + tag + '<b>' + esc(name) + '</b> <span class="hint">ID:' + esc(code) + '</span>' +
      '<br><span class="hint">型号 ' + esc(model) + ' · 网口 ' + esc(port) +
      ' · IP ' + esc(ip || '—') + ' · 组织 ' + esc(org) + ' · 经办人 ' + esc(op) + '</span></span>';
  }
  function renderCabling() {
    var focus = cablingFocusCode ? cableAssetInfo(cablingFocusCode) : null;
    var links = CABLE.links, ports = CABLE.ports, stats = CABLE.stats;
    $('cbFocusBar').classList.toggle('hidden', !cablingFocusCode);
    $('cbCtrlRow').classList.toggle('hidden', false);
    ['cbAddLink', 'cbGenPorts', 'cbAddPort'].forEach(function (id) {
      $(id).classList.toggle('hidden', !!cablingFocusCode);
    });
    $('cbBack').classList.toggle('hidden', !!cablingFocusCode);
    if (cablingFocusCode) {
      $('cbFocusTitle').innerHTML = '🔎 接线表管理：<b>' + esc(focus ? focus.name : '') +
        '</b>（' + esc(cablingFocusCode) + '）— 只读，仅展示当前设备的端口与连接';
      links = CABLE.links.filter(function (l) {
        return l.from_code === cablingFocusCode || l.to_code === cablingFocusCode;
      });
      ports = CABLE.ports.filter(function (p) { return p.asset_code === cablingFocusCode; });
      var used = ports.filter(function (p) { return p.occupied; }).length;
      stats = { total: ports.length, used: used, free: ports.length - used, links: links.length };
    }
    $('cbStats').innerHTML = [
      ['设备端口总数', stats.total || 0], ['已占用', stats.used || 0],
      ['空闲端口', stats.free || 0], ['连接数', stats.links || 0]
    ].map(function (x) {
      return '<div class="cb-stat"><div class="n">' + x[1] + '</div><div class="l">' + x[0] + '</div></div>';
    }).join('');
    $('cbLinks').innerHTML = links.length
      ? links.map(function (l) {
          var isSelfF = l.from_code === cablingFocusCode;
          return '<div class="cb-row">' +
            cableEndHtml(l, 'from', !!cablingFocusCode, isSelfF) +
            '<span class="cb-arrow">──→</span>' +
            cableEndHtml(l, 'to', !!cablingFocusCode, !isSelfF) +
            '<span class="cb-note">' + esc(l.note || '') + '</span>' +
            (cablingFocusCode ? '' : '<button class="btn sm danger" data-cb-del="' + l.id + '">断开</button>') +
            '</div>';
        }).join('')
      : '<div class="cb-empty">' + (cablingFocusCode
          ? '该设备暂无连接记录'
          : '暂无连接记录，点击「新增连接」开始') + '</div>';
    $('cbPorts').innerHTML = ports.length
      ? ports.map(function (p) {
          var peer = '';
          if (cablingFocusCode) {
            var l = links.filter(function (x) {
              return (x.from_code === cablingFocusCode && x.from_port === p.port_name) ||
                     (x.to_code === cablingFocusCode && x.to_port === p.port_name);
            })[0];
            if (l) {
              var other = l.from_code === cablingFocusCode ? 'to' : 'from';
              var oc = other === 'from' ? l.from_code : l.to_code;
              var on = other === 'from' ? l.from_name : l.to_name;
              var op = other === 'from' ? l.from_port : l.to_port;
              var oi = other === 'from' ? l.from_ip : l.to_ip;
              peer = ' → ' + esc(on) + '.' + esc(op) + (oi ? '(' + esc(oi) + ')' : '') +
                ' <span class="hint">ID:' + esc(oc) + '</span>';
            }
          }
          return '<div class="cb-row"><span>' + esc(p.asset_name) + '</span>' +
            '<span class="cb-port">' + esc(p.port_name) + '</span>' +
            '<span class="hint">' + esc(p.port_type) + '</span>' +
            '<span>' + esc(p.ip || '—') + '</span>' +
            '<span>' + esc(p.room || '') + ' ' + esc(p.cabinet || '') + '</span>' +
            '<span class="' + (p.occupied ? 'cb-used' : 'cb-free') + '">' +
            (p.occupied ? '已占用' : '空闲') + '</span>' + peer + '</div>';
        }).join('')
      : '<div class="cb-empty">' + (cablingFocusCode
          ? '该设备暂无端口，可在编辑弹窗中「按型号生成端口」'
          : '暂无端口，点击「按型号生成端口」或手动添加') + '</div>';
  }
  function fillCbAssetSelects() {
    var opts = CABLE.assets.map(function (a) {
      return '<option value="' + esc(a.code) + '">' + esc(a.name) + '（' + esc(a.code) + '）</option>';
    }).join('');
    $('linkFromAsset').innerHTML = opts; $('linkToAsset').innerHTML = opts;
    $('genAsset').innerHTML = opts; $('portAsset').innerHTML = opts;
  }
  function fillCbPortSelect(selId, assetCode) {
    var list = CABLE.ports.filter(function (p) { return p.asset_code === assetCode && !p.occupied; });
    $(selId).innerHTML = list.map(function (p) {
      return '<option value="' + p.id + '">' + esc(p.port_name) + '（' + esc(p.port_type) + '）</option>';
    }).join('') || '<option value="">该设备暂无空闲端口</option>';
  }
  function openLinkModal() {
    fillCbAssetSelects();
    fillCbPortSelect('linkFromPort', $('linkFromAsset').value);
    fillCbPortSelect('linkToPort', $('linkToAsset').value);
    $('linkNote').value = '';
    $('linkModal').classList.add('show');
  }
  async function submitLink() {
    var from = $('linkFromPort').value, to = $('linkToPort').value;
    if (!from || !to) { alert('请选择两端空闲端口'); return; }
    try {
      await api('/api/cabling/links', { method: 'POST', body: {
        from_port_id: Number(from), to_port_id: Number(to), note: $('linkNote').value
      } });
      $('linkModal').classList.remove('show');
      await loadCabling(); renderTable();
      if (editingCode) renderEditPorts();
      alert('连接已创建');
    } catch (e) { alert('创建失败：' + e.message); }
  }
  function openGenPortsModal() {
    fillCbAssetSelects(); setModelPicker('gen', '');
    $('genPortsModal').classList.add('show');
  }
  function openPortModal(assetCode) {
    fillCbAssetSelects();
    if (assetCode) $('portAsset').value = assetCode;
    $('portName').value = ''; $('portIp').value = '';
    $('portModal').classList.add('show');
  }
  async function submitPort() {
    try {
      await api('/api/cabling/ports', { method: 'POST', body: {
        code: $('portAsset').value, port_name: $('portName').value,
        port_type: $('portType').value, ip: $('portIp').value.trim()
      } });
      $('portModal').classList.remove('show');
      await loadCabling();
      if (editingCode) renderEditPorts();
      alert('端口已添加');
    } catch (e) { alert('添加失败：' + e.message); }
  }
  async function submitGenPorts() {
    try {
      var m = getModelPicker('gen');
      var d = await api('/api/cabling/ports/generate', { method: 'POST', body: {
        code: $('genAsset').value, model: m.name, model_id: m.id
      } });
      $('genPortsModal').classList.remove('show');
      await loadCabling(); renderTable();
      if (editingCode) renderEditPorts();
      alert(d.msg);
    } catch (e) { alert('生成失败：' + e.message); }
  }
  function renderTplList() {
    var groups = {};
    CABLE.templates.forEach(function (t) {
      var key = (t.vendor_name || '未分类') + ' / ' + t.model;
      (groups[key] = groups[key] || []).push(t);
    });
    $('tplList').innerHTML = Object.keys(groups).map(function (m) {
      return '<div style="margin-bottom:10px;"><b style="font-size:12px;">' + esc(m) + '</b>' +
        groups[m].map(function (t) {
          return '<div class="cb-row" style="padding:5px 10px;"><span>' + esc(t.port_name) + '</span>' +
            '<span class="hint">' + esc(t.port_type) + '</span>' +
            '<span class="hint">' + esc(t.default_ip || '无默认IP') + '</span>' +
            '<button class="btn sm danger" data-tpl-del="' + t.id + '">删除</button></div>';
        }).join('') + '</div>';
    }).join('') || '<div class="cb-empty">暂无端口模板</div>';
  }
  function openTplCfgModal() { setModelPicker('tpl', ''); renderTplList(); $('tplCfgModal').classList.add('show'); }
  async function addTpl() {
    var m = getModelPicker('tpl');
    if (!m.id) { alert('请先选择型号（可点 ＋ 新增）'); return; }
    try {
      await api('/api/cabling/templates', { method: 'POST', body: {
        model: m.name, model_id: m.id, port_name: $('tplPortName').value,
        port_type: $('tplPortType').value, default_ip: $('tplDefaultIp').value.trim()
      } });
      $('tplPortName').value = ''; $('tplDefaultIp').value = '';
      await loadCabling(); renderTplList();
    } catch (e) { alert('添加失败：' + e.message); }
  }
  /* ---------- 厂商 / 型号表格导入 ---------- */
  var MODEL_IMPORT_COLS = [
    { key: 'vendor', label: '厂商', required: true },
    { key: 'model', label: '型号', required: true },
    { key: 'port_name', label: '端口名称' },
    { key: 'port_type', label: '端口类型' },
    { key: 'default_ip', label: '默认IP' }
  ];
  function downloadModelImportTpl() {
    if (typeof XLSX === 'undefined') { alert('Excel 库未加载，请刷新页面'); return; }
    var wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      MODEL_IMPORT_COLS.map(function (c) { return c.label; }),
      ['华为', 'S5720-28P', '网口1', '网口', '192.168.1.1'],
      ['华为', 'S5720-28P', '管理口', '管理口', ''],
      ['思科', 'Catalyst 9300', '网口1', '网口', '']
    ]), '厂商型号');
    XLSX.writeFile(wb, '厂商型号导入模板.xlsx');
  }
  async function submitModelImport(file) {
    if (typeof XLSX === 'undefined') { alert('Excel 库未加载，请刷新页面'); return; }
    try {
      var buf = await new Promise(function (res, rej) {
        var fr = new FileReader();
        fr.onload = function () { res(new Uint8Array(fr.result)); };
        fr.onerror = function () { rej(new Error('读取文件失败')); };
        fr.readAsArrayBuffer(file);
      });
      var wb = XLSX.read(buf, { type: 'array' });
      var aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '', raw: false });
      if (aoa.length < 2) { alert('文件没有数据行'); return; }
      var headers = aoa[0].map(function (h) { return String(h).trim(); });
      function col(label) {
        var idx = headers.indexOf(label);
        if (idx < 0) idx = headers.findIndex(function (h) { return h && h.indexOf(label) >= 0; });
        return idx;
      }
      var vi = col('厂商'), mi = col('型号'), pi = col('端口名称'),
          ti = col('端口类型'), di = col('默认IP');
      if (vi < 0 && mi < 0) { alert('请包含「厂商」「型号」列'); return; }
      var rows = [];
      for (var r = 1; r < aoa.length; r++) {
        var row = aoa[r];
        if (!row || !String(row[vi] || '').trim() && !String(row[mi] || '').trim()) continue;
        rows.push({
          vendor: vi >= 0 ? String(row[vi] || '').trim() : '',
          model: mi >= 0 ? String(row[mi] || '').trim() : '',
          port_name: pi >= 0 ? String(row[pi] || '').trim() : '',
          port_type: ti >= 0 ? String(row[ti] || '').trim() : '',
          default_ip: di >= 0 ? String(row[di] || '').trim() : ''
        });
      }
      if (!rows.length) { alert('没有可导入的数据行'); return; }
      var d = await api('/api/models/import', { method: 'POST', body: { rows: rows } });
      await loadCabling();
      renderTplList();
      alert(d.msg + (d.skipped && d.skipped.length
        ? '\n跳过：\n' + d.skipped.slice(0, 10).join('\n') + (d.skipped.length > 10 ? '\n…' : '')
        : ''));
    } catch (e) { alert('导入失败：' + e.message); }
  }

  /* ---------- 位置选项配置 & 字段属性（超管） ---------- */
  var locCfgKind = 'room';
  function openLocCfgModal(kind) {
    locCfgKind = kind;
    $('locCfgTitle').textContent = '配置' + (kind === 'room' ? '机房' : (kind === 'cabinet' ? '机柜' : (kind === 'status' ? '设备状态' : '资产类型'))) + '选项';
    $('locNewValue').value = '';
    $('locGlobal').checked = false;
    $('locGlobal').disabled = !IS_SUPER;
    $('locGlobalWrap').style.display = IS_SUPER ? '' : 'none';
    renderLocCfgList();
    $('locCfgModal').classList.add('show');
  }
  function renderLocCfgList() {
    var list = LOCATION_OPTIONS[locCfgKind] || [];
    $('locCfgList').innerHTML = list.length
      ? list.map(function (o) {
          return '<div style="display:flex;align-items:center;gap:8px;padding:5px 0;border-bottom:1px solid var(--a-border);">' +
            '<span style="flex:1;">' + esc(o.value) + (o.owner === '' ? ' <span class="hint">（全局）</span>' : '') + '</span>' +
            ((IS_SUPER || o.owner === USER) ? '<button class="btn sm danger" data-loc-del="' + o.id + '">删除</button>' : '') + '</div>';
        }).join('')
      : '<div class="hint">暂无选项，请在下方添加</div>';
  }
  async function reloadLocationOptions() {
    var d = await api('/api/assets/location-options');
    LOCATION_OPTIONS = d.options || { room: [], cabinet: [], status: [] };
    fillLocationSelects();
    renderLocCfgList();
  }
  function renderFieldCfg() {
    var fields = ['room', 'cabinet', 'u_count', 'status', 'type']
      .concat(ASSET_COLUMNS.map(function (c) { return c.name; }));
    $('fieldCfgList').innerHTML = fields.map(function (name) {
      var c = fieldCfg(name);
      return '<div class="lm-field"><b style="width:110px;font-size:12px;">' + esc(name) + '</b>' +
        '<label><input type="checkbox" data-fc-dropdown="' + esc(name) + '"' + (c.dropdown ? ' checked' : '') + '> 下拉</label>' +
        '<label><input type="checkbox" data-fc-required="' + esc(name) + '"' + (c.required ? ' checked' : '') + '> 必填</label>' +
        '<label><input type="checkbox" data-fc-enabled="' + esc(name) + '"' + (c.enabled ? ' checked' : '') + '> 启用</label>' +
        '<input data-fc-options="' + esc(name) + '" value="' + esc((c.options || []).join(',')) + '" placeholder="选项（逗号分隔）" style="flex:1;">' +
        '<button class="btn sm" data-fc-save="' + esc(name) + '">保存</button></div>';
    }).join('');
  }
  async function saveFieldCfg(name) {
    var q = function (attr) { return $('fieldCfgList').querySelector('[data-fc-' + attr + '="' + name + '"]'); };
    try {
      var d = await api('/api/assets/field-config/' + encodeURIComponent(name), { method: 'PUT', body: {
        dropdown: q('dropdown').checked, required: q('required').checked,
        enabled: q('enabled').checked, options: q('options').value
      } });
      await bootstrap();
      renderFieldCfg();
      alert(d.msg || '已保存');
    } catch (e) { alert('保存失败：' + e.message); }
  }

  /* ---------- 资产页设置面板：自定义台账 ---------- */
  var myLedgers = [], currentLedgerId = null, currentLedgerData = null;
  var INVITE_PERMS = {
    view: { 'data.view': 1 },
    edit: { 'data.view': 1, 'data.edit': 1, 'file.upload': 1, 'file.download': 1,
            'qr.generate': 1, 'export': 1 }
  };
  function newColId() {
    var s = '';
    for (var i = 0; i < 32; i++) s += Math.floor(Math.random() * 16).toString(16);
    return s;
  }
  async function loadMyLedgers() {
    try {
      var d = await api('/api/ledgers?light=1');
      myLedgers = d.ledgers || [];
      var group = $('myLedgerGroup');
      if (group) {
        group.innerHTML = myLedgers.map(function (l) {
          return '<option value="' + l.id + '">' + esc(l.name) +
            (l.asset_mirror ? '（自动同步）' : '') + '</option>';
        }).join('');
      }
    } catch (e) { console.warn('加载台账列表失败', e); }
  }
  function isMirrorLedger(lid) {
    var l = myLedgers.filter(function (x) { return Number(x.id) === Number(lid); })[0];
    return !!(l && l.asset_mirror);
  }
  function refreshLedgerManage() {
    var val = $('ledgerSel').value;
    state.view = val;
    state.page = 1; state.selected = {}; state.filters = {};
    var isReal = /^\d+$/.test(val);
    $('ledgerManage').classList.toggle('hidden', !isReal);
    if (!isReal) { currentLedgerId = null; currentLedgerData = null; renderTable(); return; }
    currentLedgerId = Number(val);
    var l = myLedgers.filter(function (x) { return x.id === currentLedgerId; })[0];
    var isMirror = !!(l && l.asset_mirror);
    $('lmName').textContent = l ? l.name : ('台账 #' + currentLedgerId);
    $('lmMirrorNote').classList.toggle('hidden', !isMirror);
    $('lmFieldsToggle').classList.toggle('hidden', isMirror);
    $('lmInvite').classList.toggle('hidden', isMirror);
    $('lmDelete').classList.toggle('hidden', isMirror);
    $('lmFields').classList.add('hidden');
    loadLedgerFields(currentLedgerId);
  }
  async function loadLedgerFields(lid) {
    try {
      var d = await api('/api/ledgers/' + lid);
      currentLedgerData = d.ledger || d;
      renderLedgerFields();
      renderTable();
    } catch (e) { alert('加载台账字段失败：' + e.message); }
  }
  function renderLedgerFields() {
    if (!currentLedgerData) return;
    var head = (currentLedgerData.data || [])[0] || [];
    var host = $('lmFields');
    if (isMirrorLedger(currentLedgerId)) {
      host.innerHTML = '<div class="hint">镜像台账字段（由资产台账自动同步，不可编辑）：' +
        head.slice(1).map(esc).join(' · ') + '</div>';
      return;
    }
    host.innerHTML = head.map(function (h, i) {
      if (i === 0) return '';  // __uuid__ 是内部稳定行标识，不展示、不可编辑
      return '<div class="lm-field"><span class="lm-idx">' + i + '</span>' +
        '<input data-col-name="' + i + '" value="' + esc(h) + '">' +
        '<button class="btn sm" data-col-save="' + i + '">改名</button>' +
        '<button class="btn sm" data-col-opt="' + i + '">选项列</button>' +
        '<button class="btn sm danger" data-col-del="' + i + '">删除</button></div>';
    }).join('') +
      '<div style="margin-top:8px;display:flex;gap:8px;">' +
      '<input id="lmNewCol" placeholder="新字段名" style="padding:6px 9px;border:1px solid var(--a-border);border-radius:5px;font-size:12px;">' +
      '<button class="btn sm" id="lmAddCol">+ 添加列</button></div>';
  }
  async function saveLedgerPayload(payload) {
    await api('/api/ledgers/' + currentLedgerId, { method: 'PUT', body: payload });
    await loadLedgerFields(currentLedgerId);
  }
  function openNewLedgerModal() {
    $('nlName').value = '';
    $('newLedgerModal').classList.add('show');
    $('nlName').focus();
  }
  async function submitNewLedger() {
    var name = $('nlName').value.trim();
    if (!name) { alert('请填写台账名称'); return; }
    try {
      var d = await api('/api/ledgers', { method: 'POST', body: { name: name } });
      $('newLedgerModal').classList.remove('show');
      await loadMyLedgers();
      $('ledgerSel').value = String(d.ledger.id);
      refreshLedgerManage();
      alert('台账已创建：' + name);
    } catch (e) { alert('创建失败：' + e.message); }
  }
  async function openInviteModal() {
    if (!currentLedgerId) { alert('请先选择你的台账'); return; }
    $('invLedgerName').textContent = $('lmName').textContent;
    try {
      var d = await api('/api/orgs/people');
      var orgs = d.orgs || [], people = d.people || [], byOrg = {};
      people.forEach(function (u) { (byOrg[u.org_id] = byOrg[u.org_id] || []).push(u); });
      var html = '';
      orgs.forEach(function (o) {
        var list = byOrg[o.id] || [];
        if (!list.length) return;
        html += '<div class="inv-org">' + esc(o.path || o.name) + '</div>' +
          list.map(function (u) {
            return '<label class="inv-user"><input type="checkbox" value="' + esc(u.username) + '">' + esc(u.username) + '</label>';
          }).join('');
      });
      var loose = people.filter(function (u) { return !u.org_id; });
      if (loose.length) {
        html += '<div class="inv-org">无组织</div>' + loose.map(function (u) {
          return '<label class="inv-user"><input type="checkbox" value="' + esc(u.username) + '">' + esc(u.username) + '</label>';
        }).join('');
      }
      $('invTree').innerHTML = html || '<div class="hint">当前组织下暂无可邀请成员</div>';
    } catch (e) { alert('加载组织成员失败：' + e.message); return; }
    $('inviteModal').classList.add('show');
  }
  async function submitInvite() {
    var checked = Array.prototype.slice.call($('invTree').querySelectorAll('input:checked'))
      .map(function (c) { return c.value; });
    if (!checked.length) { alert('请先勾选要邀请的成员'); return; }
    var roleVal = document.querySelector('input[name=invRole]:checked').value;
    var ok = 0, fail = [];
    for (var i = 0; i < checked.length; i++) {
      try {
        await api('/api/ledgers/' + currentLedgerId + '/members', { method: 'POST', body: {
          username: checked[i], role: 'member', permissions: INVITE_PERMS[roleVal],
          preset: roleVal === 'view' ? 'member_view' : 'member_edit'
        } });
        ok++;
      } catch (e) { fail.push(checked[i] + '：' + e.message); }
    }
    $('inviteModal').classList.remove('show');
    alert('已邀请 ' + ok + ' 人' + (fail.length ? '，失败：' + fail.join('；') : ''));
  }

  async function init() {
    try {
      await bootstrap();
      loadMyLedgers();
      renderMyLedgerCard();
      renderColCfg();
      renderTable();
      bind();
    } catch (e) {
      document.body.innerHTML = '<div style="padding:40px;font-family:sans-serif;">加载失败：' + esc(e.message) + '</div>';
    }
  }


  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
