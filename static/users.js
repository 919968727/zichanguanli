/* users.js —— 用户管理页（系统角色 / 树形组织 / 功能开关） */
(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  async function api(url, options) {
    options = options || {};
    options.headers = Object.assign(
      { 'Content-Type': 'application/json', 'X-CSRF-Token': CSRF },
      options.headers || {}
    );
    var res = await fetch(url, options);
    if (res.status === 401) { location.href = '/'; throw new Error('未登录'); }
    var data = {};
    try { data = await res.json(); } catch (e) {}
    if (!res.ok) { throw new Error(data.msg || ('请求失败 ' + res.status)); }
    return data;
  }
  function roleTag(role) {
    var label = ({ super_admin: '超级管理员', admin: '管理员', user: '普通用户' })[role] || role;
    return '<span class="tag tag-role ' + esc(role) + '">' + esc(label) + '</span>';
  }

  var context = null;   // /api/admin/context 结果
  var orgs = [];
  var users = [];
  var featureUser = null;

  /* ---------- 用户列表 ---------- */
  async function loadUsers() {
    try {
      var d = await api('/api/admin/users');
      users = d.users || [];
      $('umPendingCount').textContent = d.pending_count || 0;
      var tbody = $('umUserRows');
      if (!users.length) {
        tbody.innerHTML = '<tr><td colspan="9" class="um-empty">暂无用户</td></tr>';
        return;
      }
      var orgName = {};
      orgs.forEach(function (o) { orgName[o.id] = o.name; });
      tbody.innerHTML = users.map(function (u) {
        var isSelf = u.username === CURRENT_USER;
        var canManage = IS_SUPER || (context && context.role === 'admin');
        var acts = [];
        if (u.status === 'pending' && canManage) {
          acts.push('<button class="um-btn" data-act="approve" data-u="' + esc(u.username) + '">通过注册</button>');
        }
        if (canManage) {
          acts.push('<button class="um-btn" data-act="edit-addr" data-u="' + esc(u.username) + '">' +
            (u.region_name || u.address ? '改地址' : '补地址') + '</button>');
        }
        if (canManage && !isSelf) {
          acts.push('<button class="um-btn" data-act="reset-pwd" data-u="' + esc(u.username) + '">改密码</button>');
          acts.push('<button class="um-btn danger" data-act="delete" data-u="' + esc(u.username) + '">删除</button>');
        }
        return '<tr>' +
          '<td>' + esc(u.username) + (isSelf ? '（我）' : '') + '</td>' +
          '<td>' + roleTag(u.role) + '</td>' +
          '<td>' + esc(u.org_name || '—') + '</td>' +
          '<td>' + esc(u.province || '—') + '</td>' +
          '<td>' + esc(u.city || '—') + '</td>' +
          '<td>' + esc(u.district || '—') + '</td>' +
          '<td class="addr-text" title="' + esc(u.address || '') + '">' + (u.address ? esc(u.address) : '—') + '</td>' +
          '<td><span class="tag tag-status-' + esc(u.status) + '">' +
            (u.status === 'approved' ? '已通过' : '待审批') + '</span></td>' +
          '<td><div class="um-actions">' + (acts.join('') || '—') + '</div></td>' +
        '</tr>';
      }).join('');
    } catch (e) { alert('加载用户失败：' + e.message); }
  }

  /* ---------- 地区树形选择（省 / 市 / 区县，两个弹窗共用） ---------- */
  // cfg: {picker, btn, code, name, panel, search, tree}
  var regionPickers = {
    create: { picker: 'umRegionPicker', btn: 'umRegionBtn', code: 'umRegionCode', name: 'umRegionName',
      panel: 'umRegionPanel', search: 'umRegionSearch', tree: 'umRegionTree', collapsed: {},
      province: 'umProvince', city: 'umCity', district: 'umDistrict',
      hProvince: 'umRegionProvince', hCity: 'umRegionCity', hDistrict: 'umRegionDistrict' },
    edit: { picker: 'umAddrRegionPicker', btn: 'umAddrRegionBtn', code: 'umAddrRegionCode', name: 'umAddrRegionName',
      panel: 'umAddrRegionPanel', search: 'umAddrRegionSearch', tree: 'umAddrRegionTree', collapsed: {},
      province: 'umAddrProvince', city: 'umAddrCity', district: 'umAddrDistrict',
      hProvince: 'umAddrRegionProvince', hCity: 'umAddrRegionCity', hDistrict: 'umAddrRegionDistrict' }
  };
  function findRegionPath(code) {
    var roots = window.CHINA_REGIONS || [];
    for (var i = 0; i < roots.length; i++) {
      var p = roots[i];
      if (p.code === code) return [p.name, '', ''];
      for (var j = 0; j < (p.children || []).length; j++) {
        var c = p.children[j];
        if (c.code === code) return [p.name, c.name, ''];
        for (var k = 0; k < (c.children || []).length; k++) {
          var d = c.children[k];
          if (d.code === code) return [p.name, c.name, d.name];
        }
      }
    }
    return ['', '', ''];
  }
  function renderRegionTree(key) {
    var cfg = regionPickers[key];
    var q = ($(cfg.search).value || '').trim().toLowerCase();
    var roots = window.CHINA_REGIONS || [];
    function nodeHtml(n) {
      var kids = n.children || [];
      var hit = !q || (n.name || '').toLowerCase().indexOf(q) >= 0 ||
        kids.some(function(c){ return (c.name||'').toLowerCase().indexOf(q) >= 0 || (c.children||[]).some(function(d){ return (d.name||'').toLowerCase().indexOf(q) >= 0; }); });
      if (!hit) return '';
      var collapsed = cfg.collapsed[n.code] && !q;
      var chosen = $(cfg.code).value === n.code;
      var html = '<div class="rp-node"><div class="rp-row' + (chosen ? ' sel' : '') + '" data-code="' + esc(n.code) + '" data-name="' + esc(n.name) + '">' +
        (kids.length ? '<span class="rp-caret">' + (collapsed ? '▸' : '▾') + '</span>' : '<span class="rp-caret">·</span>') +
        esc(n.name) + '<span class="rp-code">' + esc(n.code) + '</span></div>';
      if (!collapsed && kids.length) html += '<div class="rp-children">' + kids.map(nodeHtml).join('') + '</div>';
      return html + '</div>';
    }
    $(cfg.tree).innerHTML = roots.map(nodeHtml).join('') || '<div class="rp-none">没有匹配的地区</div>';
    if (!cfg.bound) {
      $(cfg.tree).addEventListener('click', function (e) {
        var el = e.target.closest('[data-code]');
        if (!el) return;
        var code = el.dataset.code, name = el.dataset.name;
        var isLeaf = !(el.nextElementSibling && el.nextElementSibling.classList.contains('rp-children'));
        if (isLeaf) {
          var path = findRegionPath(code);
          $(cfg.code).value = code;
          $(cfg.name).value = name;
          $(cfg.btn).textContent = name;
          $(cfg.hProvince).value = path[0];
          $(cfg.hCity).value = path[1];
          $(cfg.hDistrict).value = path[2];
          $(cfg.province).value = path[0];
          $(cfg.city).value = path[1];
          $(cfg.district).value = path[2];
          setTimeout(function () {
            $(cfg.panel).classList.add('hidden');
            $(cfg.picker).classList.remove('open');
          }, 0);
        } else {
          cfg.collapsed[code] = !cfg.collapsed[code];
          renderRegionTree(key);
        }
      });
      cfg.bound = true;
    }
  }
  function openRegionPicker(key) {
    var cfg = regionPickers[key];
    $(cfg.panel).classList.remove('hidden');
    $(cfg.picker).classList.add('open');
    $(cfg.search).value = '';
    renderRegionTree(key);
    $(cfg.search).focus();
  }
  function closeRegionPicker(key) {
    var cfg = regionPickers[key];
    $(cfg.panel).classList.add('hidden');
    $(cfg.picker).classList.remove('open');
  }
  function resetRegionPicker(key, label) {
    var cfg = regionPickers[key];
    $(cfg.code).value = '';
    $(cfg.name).value = '';
    $(cfg.hProvince).value = ''; $(cfg.hCity).value = ''; $(cfg.hDistrict).value = '';
    $(cfg.province).value = ''; $(cfg.city).value = ''; $(cfg.district).value = '';
    $(cfg.btn).textContent = label || '请选择省 / 市 / 区县';
    closeRegionPicker(key);
  }

  /* ---------- 组织架构（层级树 + 成员） ---------- */
  var collapsedOrgs = {};
  var editingOrgId = null;
  function roleLabel(r) { return r === 'super_admin' ? '超管' : r === 'admin' ? '管理员' : '成员'; }
  function orgPath(oid) {
    if (oid == null) return '';
    var parts = [], cur = orgs.filter(function (o) { return o.id === oid; })[0], guard = 0;
    while (cur && guard++ < 20) {
      parts.unshift(cur.name);
      var pid = cur.parent_id;
      cur = pid == null ? null : orgs.filter(function (o) { return o.id === pid; })[0];
    }
    return parts.join(' / ');
  }
  function flattenOrgs() {
    var out = [], seen = {};
    function walk(pid, depth) {
      orgs.filter(function (o) { return o.parent_id === pid && !seen[o.id]; }).forEach(function (o) {
        seen[o.id] = true; o._depth = depth; out.push(o); walk(o.id, depth + 1);
      });
    }
    walk(null, 0);
    orgs.forEach(function (o) { if (!seen[o.id]) { o._depth = 0; out.push(o); } });
    return out;
  }
  function orgOptionsHtml(withEmpty, selectedId) {
    var html = withEmpty ? '<option value="">（无组织 / 顶层）</option>' : '';
    flattenOrgs().forEach(function (o) {
      var prefix = o._depth ? new Array(o._depth + 1).join('　') + '└ ' : '';
      html += '<option value="' + o.id + '"' + (Number(selectedId) === o.id ? ' selected' : '') + '>' +
        prefix + esc(o.name) + '</option>';
    });
    return html;
  }
  function orgMembersHtml(oid) {
    var list = users.filter(function (u) { return u.org_id === oid; });
    if (!list.length) return '<div class="org-members"><span class="org-empty-member">暂无成员</span></div>';
    return '<div class="org-members">' + list.map(function (u) {
      return '<span class="org-member' + (u.username === CURRENT_USER ? ' m-self' : '') + '">' +
        '<span class="m-avatar">' + esc((u.username || '?').slice(0, 1).toUpperCase()) + '</span>' +
        esc(u.username) + '<span class="m-role">' + roleLabel(u.role) + '</span></span>';
    }).join('') + '</div>';
  }
  function orgNodeHtml(o) {
    var children = orgs.filter(function (c) { return c.parent_id === o.id; });
    var hasChildren = children.length > 0;
    var collapsed = !!collapsedOrgs[o.id];
    var cnt = users.filter(function (u) { return u.org_id === o.id; }).length;
    return '<li class="org-node">' +
      '<div class="org-row">' +
        (hasChildren
          ? '<button class="org-toggle" data-act="org-toggle" data-id="' + o.id + '" title="' + (collapsed ? '展开' : '收起') + '">' + (collapsed ? '+' : '−') + '</button>'
          : '<span class="org-toggle leaf">·</span>') +
        '<span class="org-icon">🏢</span>' +
        '<span class="org-main"><span class="org-name">' + esc(o.name) + '</span>' +
          '<span class="org-path">' + esc(o.parent_id == null ? '顶级组织' : orgPath(o.parent_id)) + '</span></span>' +
        '<span class="org-count">' + cnt + ' 人</span>' +
        '<span class="org-spacer"></span>' +
        '<span class="org-ops">' +
          '<button data-act="org-edit" data-id="' + o.id + '" title="重命名 / 调整层级">编辑</button>' +
          '<button data-act="org-add-child" data-id="' + o.id + '" title="新建子组织">+子组织</button>' +
          '<button class="danger" data-act="org-del" data-id="' + o.id + '" title="删除">删除</button>' +
        '</span>' +
      '</div>' +
      (collapsed ? '' : orgMembersHtml(o.id) +
        (hasChildren ? '<ul class="org-children">' + children.map(orgNodeHtml).join('') + '</ul>' : '')) +
      '</li>';
  }
  function loadOrgTree() {
    var roots = orgs.filter(function (o) { return o.parent_id == null; });
    $('umOrgTree').innerHTML = roots.length
      ? roots.map(orgNodeHtml).join('')
      : '<li class="um-empty">暂无组织，点击「新建组织」创建顶层组织</li>';
    var sel = $('umOrgParent');
    var prev = sel.value;
    sel.innerHTML = orgOptionsHtml(true, null);
    if (prev && sel.querySelector('option[value="' + prev + '"]')) sel.value = prev;
  }
  async function reloadOrgs() {
    var d = await api('/api/admin/context');
    orgs = d.orgs || [];
    await loadUsers();
    loadOrgTree();
  }

  /* ---------- 编辑用户地址 ---------- */
  var addrUser = null;
  function openAddressModal(username) {
    addrUser = username;
    var u = null;
    users.forEach(function (x) { if (x.username === username) u = x; });
    $('umAddrTitle').textContent = '编辑「' + username + '」的地址';
    $('umAddrRegionCode').value = u ? (u.region_code || '') : '';
    $('umAddrRegionName').value = u ? (u.region_name || '') : '';
    $('umAddrRegionProvince').value = u ? (u.province || '') : '';
    $('umAddrRegionCity').value = u ? (u.city || '') : '';
    $('umAddrRegionDistrict').value = u ? (u.district || '') : '';
    $('umAddrProvince').value = u ? (u.province || '') : '';
    $('umAddrCity').value = u ? (u.city || '') : '';
    $('umAddrDistrict').value = u ? (u.district || '') : '';
    $('umAddrRegionBtn').textContent = u && u.region_name ? u.region_name : '请选择省 / 市 / 区县';
    $('umAddrDetail').value = u ? (u.address || '') : '';
    closeRegionPicker('edit');
    $('umAddrModal').classList.remove('hidden');
  }

  /* ---------- 修改密码 ---------- */
  var pwdUser = null;
  function openPwdModal(username) {
    pwdUser = username;
    $('umPwdTitle').textContent = '修改「' + username + '」的密码';
    $('umPwdNew').value = '';
    $('umPwdConfirm').value = '';
    $('umPwdModal').classList.remove('hidden');
    $('umPwdNew').focus();
  }

  /* ---------- 新建用户 ---------- */
  function fillOrgSelect(sel, withEmpty) {
    var prev = sel.value;
    sel.innerHTML = orgOptionsHtml(withEmpty, null);
    if (prev && sel.querySelector('option[value="' + prev + '"]')) sel.value = prev;
  }
  function openUserModal() {
    $('umNewUsername').value = '';
    $('umNewPassword').value = '';
    $('umNewRole').value = 'user';
    // 管理员只能建普通用户
    var adminOpt = $('umNewRoleAdmin');
    if (adminOpt) adminOpt.style.display = IS_SUPER ? '' : 'none';
    fillOrgSelect($('umNewOrg'), true);
    $('umNewAddress').value = '';
    resetRegionPicker('create');
    $('umUserModal').classList.remove('hidden');
  }

  /* ---------- 功能开关 ---------- */
  function fillFeatureUsers() {
    var sel = $('umFeatureUser');
    var prev = sel.value;
    sel.innerHTML = users.map(function (u) {
      return '<option value="' + esc(u.username) + '">' + esc(u.username) + '</option>';
    }).join('');
    if (prev && sel.querySelector('option[value="' + prev + '"]')) sel.value = prev;
    featureUser = sel.value || null;
  }
  async function loadFeatures() {
    if (!featureUser) { $('umFeatureGrid').innerHTML = '<div class="um-empty">暂无用户</div>'; return; }
    try {
      var d = await api('/api/admin/users/' + encodeURIComponent(featureUser) + '/features');
      var f = d.features || {};
      $('umFeatureGrid').innerHTML = (context.features || []).map(function (item) {
        var on = !!f[item.key];
        return '<div class="feature-card"><label>' + esc(item.label) + '</label>' +
          '<button class="um-switch ' + (on ? 'on' : '') + '" data-feature="' + esc(item.key) + '" aria-label="' + esc(item.label) + '"></button></div>';
      }).join('');
    } catch (e) { alert('加载功能权限失败：' + e.message); }
  }

  /* ---------- 事件 ---------- */
  function bind() {
    document.querySelectorAll('.um-tab').forEach(function (tab) {
      tab.addEventListener('click', function () {
        document.querySelectorAll('.um-tab').forEach(function (t) { t.classList.remove('active'); });
        document.querySelectorAll('.um-panel').forEach(function (p) { p.classList.remove('active'); });
        tab.classList.add('active');
        $('umPanel' + tab.dataset.tab.charAt(0).toUpperCase() + tab.dataset.tab.slice(1)).classList.add('active');
      });
    });
    $('umRefreshUsers').addEventListener('click', loadUsers);
    $('umAddUser').addEventListener('click', openUserModal);
    $('umUserCancel').addEventListener('click', function () { $('umUserModal').classList.add('hidden'); });
    $('umPwdCancel').addEventListener('click', function () { $('umPwdModal').classList.add('hidden'); });
    $('umPwdSave').addEventListener('click', async function () {
      var p1 = $('umPwdNew').value, p2 = $('umPwdConfirm').value;
      if (p1.length < 4) { alert('密码至少 4 位'); return; }
      if (p1 !== p2) { alert('两次输入的密码不一致'); return; }
      try {
        var d = await api('/api/admin/users/' + encodeURIComponent(pwdUser) + '/password',
          { method: 'PUT', body: JSON.stringify({ password: p1 }) });
        $('umPwdModal').classList.add('hidden');
        alert(d.msg || '密码已修改');
      } catch (e) { alert('修改失败：' + e.message); }
    });
    $('umUserSave').addEventListener('click', async function () {
      var username = $('umNewUsername').value.trim();
      var password = $('umNewPassword').value;
      var role = $('umNewRole').value;
      var org = $('umNewOrg').value || null;
      var regionCode = $('umRegionCode').value;
      var regionName = $('umRegionName').value;
      var province = $('umRegionProvince').value;
      var city = $('umRegionCity').value;
      var district = $('umRegionDistrict').value;
      var address = $('umNewAddress').value.trim();
      if (!username || username.length < 2) { alert('用户名至少 2 字符'); return; }
      if (password.length < 4) { alert('密码至少 4 位'); return; }
      if (!province || !city || !district) { alert('请选择省份、城市、区县'); return; }
      if (!address) { alert('请填写详细地址'); return; }
      try {
        await api('/api/admin/users', {
          method: 'POST',
          body: JSON.stringify({ username: username, password: password, role: role, org_id: org,
            region_code: regionCode, region_name: regionName,
            province: province, city: city, district: district, address: address })
        });
        $('umUserModal').classList.add('hidden');
        await loadUsers();
        loadOrgTree();
        fillFeatureUsers();
        loadFeatures();
      } catch (e) { alert('创建失败：' + e.message); }
    });
    // 地区选择器
    $('umRegionBtn').addEventListener('click', function (e) { e.stopPropagation(); openRegionPicker('create'); });
    $('umAddrRegionBtn').addEventListener('click', function (e) { e.stopPropagation(); openRegionPicker('edit'); });
    ['umRegionSearch', 'umAddrRegionSearch'].forEach(function (id) {
      $(id).addEventListener('click', function (e) { e.stopPropagation(); });
      $(id).addEventListener('input', function () {
        renderRegionTree(id === 'umRegionSearch' ? 'create' : 'edit');
      });
    });
    ['umRegionPanel', 'umAddrRegionPanel'].forEach(function (id) {
      $(id).addEventListener('click', function (e) { e.stopPropagation(); });
    });
    document.addEventListener('click', function () { closeRegionPicker('create'); closeRegionPicker('edit'); });
    $('umAddrCancel').addEventListener('click', function () { $('umAddrModal').classList.add('hidden'); });
    $('umAddrSave').addEventListener('click', async function () {
      if (!addrUser) return;
      var code = $('umAddrRegionCode').value, name = $('umAddrRegionName').value;
      var province = $('umAddrRegionProvince').value;
      var city = $('umAddrRegionCity').value;
      var district = $('umAddrRegionDistrict').value;
      var detail = $('umAddrDetail').value.trim();
      if (!province || !city || !district) { alert('请选择省份、城市、区县'); return; }
      if (!detail) { alert('请填写详细地址'); return; }
      try {
        await api('/api/admin/users/' + encodeURIComponent(addrUser) + '/address', {
          method: 'PUT',
          body: JSON.stringify({ region_code: code, region_name: name,
            province: province, city: city, district: district, address: detail })
        });
        $('umAddrModal').classList.add('hidden');
        await loadUsers();
      } catch (e) { alert('保存失败：' + e.message); }
    });

    $('umRefreshOrgs').addEventListener('click', function () { reloadOrgs().catch(function (e) { alert('刷新失败：' + e.message); }); });
    $('umRefreshFeatures').addEventListener('click', loadFeatures);
    $('umFeatureUser').addEventListener('change', function () { featureUser = this.value; loadFeatures(); });

    $('umUserRows').addEventListener('click', async function (e) {
      var btn = e.target.closest('button[data-act]');
      if (!btn) return;
      var u = btn.dataset.u, act = btn.dataset.act;
      try {
        if (act === 'approve') {
          if (!confirm('通过用户「' + u + '」的注册申请？')) return;
          await api('/api/admin/users/' + encodeURIComponent(u) + '/approve', { method: 'POST' });
          await loadUsers();
        } else if (act === 'delete') {
          if (!confirm('删除用户「' + u + '」？此操作不可恢复。')) return;
          await api('/api/admin/users/' + encodeURIComponent(u), { method: 'DELETE' });
          await loadUsers().then(loadOrgTree);
        } else if (act === 'reset-pwd') {
          openPwdModal(u);
        } else if (act === 'edit-addr') {
          openAddressModal(u);
        }
      } catch (err) { alert('操作失败：' + err.message); }
    });

    $('umOrgTree').addEventListener('click', async function (e) {
      var btn = e.target.closest('button[data-act]');
      if (!btn) return;
      var id = Number(btn.dataset.id);
      var act = btn.dataset.act;
      if (act === 'org-toggle') {
        collapsedOrgs[id] = !collapsedOrgs[id];
        loadOrgTree();
      } else if (act === 'org-edit') {
        openOrgModal(id);
      } else if (act === 'org-add-child') {
        openOrgModal(null, id);
      } else if (act === 'org-del') {
        if (!confirm('删除该组织？需先移走其下用户与子组织。')) return;
        try {
          await api('/api/admin/orgs/' + id, { method: 'DELETE' });
          await reloadOrgs();
        } catch (err) { alert('删除失败：' + err.message); }
      }
    });

    $('umOrgExpandAll').addEventListener('click', function () { collapsedOrgs = {}; loadOrgTree(); });
    $('umOrgCollapseAll').addEventListener('click', function () {
      orgs.forEach(function (o) { collapsedOrgs[o.id] = true; });
      loadOrgTree();
    });
    $('umAddOrg').addEventListener('click', function () { openOrgModal(null); });
    $('umOrgCancel').addEventListener('click', function () { $('umOrgModal').classList.add('hidden'); });
    $('umOrgSave').addEventListener('click', async function () {
      var name = $('umOrgName').value.trim();
      if (!name) { alert('请填写组织名称'); return; }
      var pid = $('umOrgParent').value || null;
      var payload = JSON.stringify({ name: name, parent_id: pid });
      try {
        if (editingOrgId) {
          await api('/api/admin/orgs/' + editingOrgId, { method: 'PUT', body: payload });
        } else {
          await api('/api/admin/orgs', { method: 'POST', body: payload });
        }
        $('umOrgModal').classList.add('hidden');
        $('umOrgName').value = '';
        await reloadOrgs();
      } catch (e) { alert('保存失败：' + e.message); }
    });

    $('umFeatureGrid').addEventListener('click', async function (e) {
      var btn = e.target.closest('.um-switch');
      if (!btn || !featureUser) return;
      var feature = btn.dataset.feature;
      var enabled = !btn.classList.contains('on');
      try {
        await api('/api/admin/users/' + encodeURIComponent(featureUser) + '/features/' + encodeURIComponent(feature),
          { method: 'PUT', body: JSON.stringify({ enabled: enabled }) });
        btn.classList.toggle('on', enabled);
      } catch (err) { alert('设置失败：' + err.message); }
    });
  }

  function openOrgModal(orgId, parentId) {
    editingOrgId = orgId || null;
    var o = orgs.filter(function (x) { return x.id === orgId; })[0];
    $('umOrgModalTitle').textContent = o ? '编辑组织' : '新建组织';
    $('umOrgSave').textContent = o ? '保存' : '创建';
    $('umOrgName').value = o ? o.name : '';
    $('umOrgParent').innerHTML = orgOptionsHtml(true, null);
    var pid = o ? o.parent_id : parentId;
    $('umOrgParent').value = pid == null ? '' : String(pid);
    $('umOrgModal').classList.remove('hidden');
  }

  async function init() {
    try {
      context = await api('/api/admin/context');
      orgs = context.orgs || [];
      await loadUsers();
      loadOrgTree();
      fillFeatureUsers();
      loadFeatures();
      bind();
    } catch (e) {
      document.querySelector('.um-wrap').innerHTML = '<div class="um-empty">加载失败：' + esc(e.message) + '</div>';
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
