"""UseAsset.py —— 资产管理独立数据层（Asset.db）
表：assets / shipments / lifecycle / attachments
约定沿用 UseSqlite：WAL、busy_timeout、CREATE TABLE IF NOT EXISTS + ALTER 幂等迁移。
"""
import os
import json
import sqlite3
from datetime import datetime

from path_helper import data_path

ASSET_DB = data_path('Asset.db')
ATTACH_DIR = data_path('asset_attachments')


def _now():
    return datetime.now().strftime('%Y-%m-%d %H:%M:%S')


def _connect():
    conn = sqlite3.connect(ASSET_DB, timeout=10)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute('PRAGMA journal_mode=WAL')
        conn.execute('PRAGMA synchronous=NORMAL')
        conn.execute('PRAGMA busy_timeout=10000')
    except sqlite3.Error:
        pass
    return conn


def _jdump(v):
    return json.dumps(v or {}, ensure_ascii=False)


def _jload(s, fallback):
    try:
        out = json.loads(s or 'null')
        return out if isinstance(out, type(fallback)) else fallback
    except Exception:
        return fallback


# 设备状态枚举：首页统计与告警均以此为准
ASSET_STATUSES = ['在用', '闲置', '堪用', '维修中', '故障', '报废']


def init_asset_db():
    os.makedirs(ATTACH_DIR, exist_ok=True)
    conn = _connect()
    try:
        conn.executescript('''
        CREATE TABLE IF NOT EXISTS assets (
            code TEXT PRIMARY KEY,
            owner TEXT NOT NULL,
            org TEXT NOT NULL DEFAULT '',
            name TEXT NOT NULL,
            type TEXT NOT NULL DEFAULT '',
            model TEXT NOT NULL DEFAULT '',
            in_type TEXT NOT NULL DEFAULT '采购入库',
            room TEXT NOT NULL DEFAULT '',
            cabinet TEXT NOT NULL DEFAULT '',
            u_count TEXT NOT NULL DEFAULT '',
            operator TEXT NOT NULL DEFAULT '',
            source TEXT NOT NULL DEFAULT '',
            date TEXT NOT NULL DEFAULT '',
            custom TEXT NOT NULL DEFAULT '{}',
            loc_values TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_assets_owner ON assets(owner);
        CREATE TABLE IF NOT EXISTS shipments (
            id TEXT PRIMARY KEY,
            code TEXT NOT NULL,
            name TEXT NOT NULL,
            type TEXT NOT NULL DEFAULT '',
            model TEXT NOT NULL DEFAULT '',
            from_user TEXT NOT NULL,
            from_org TEXT NOT NULL DEFAULT '',
            from_operator TEXT NOT NULL DEFAULT '',
            to_user TEXT NOT NULL,
            to_org TEXT NOT NULL DEFAULT '',
            date TEXT NOT NULL DEFAULT '',
            note TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'pending',
            custom_values TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL,
            received_at TEXT DEFAULT '',
            received_by TEXT DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_ship_to ON shipments(to_user, status);
        CREATE INDEX IF NOT EXISTS idx_ship_from ON shipments(from_user);
        CREATE TABLE IF NOT EXISTS lifecycle (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            asset_code TEXT NOT NULL,
            type TEXT NOT NULL,
            title TEXT NOT NULL,
            time TEXT NOT NULL,
            place TEXT NOT NULL DEFAULT '',
            from_who TEXT NOT NULL DEFAULT '',
            to_who TEXT NOT NULL DEFAULT '',
            person TEXT NOT NULL DEFAULT '',
            note TEXT NOT NULL DEFAULT '',
            changes TEXT NOT NULL DEFAULT '[]',
            ts INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_life_asset ON lifecycle(asset_code, ts);
        CREATE TABLE IF NOT EXISTS attachments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            owner_type TEXT NOT NULL,
            owner_id TEXT NOT NULL,
            filename TEXT NOT NULL,
            mime TEXT NOT NULL DEFAULT '',
            size INTEGER NOT NULL DEFAULT 0,
            path TEXT NOT NULL,
            uploader TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_att_owner ON attachments(owner_type, owner_id);
        CREATE TABLE IF NOT EXISTS asset_columns (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            type TEXT NOT NULL DEFAULT 'text',
            options TEXT NOT NULL DEFAULT '[]',
            created_by TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS asset_location_options (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            owner TEXT NOT NULL DEFAULT '',
            kind TEXT NOT NULL,
            value TEXT NOT NULL,
            created_at TEXT NOT NULL,
            UNIQUE(owner, kind, value)
        );
        CREATE INDEX IF NOT EXISTS idx_locopt_owner ON asset_location_options(owner, kind);
        CREATE TABLE IF NOT EXISTS asset_field_config (
            name TEXT PRIMARY KEY,
            dropdown INTEGER NOT NULL DEFAULT 1,
            required INTEGER NOT NULL DEFAULT 0,
            enabled INTEGER NOT NULL DEFAULT 1,
            options TEXT NOT NULL DEFAULT '[]'
        );
        CREATE TABLE IF NOT EXISTS vendors (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            created_by TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS device_models (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            vendor_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            created_by TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            UNIQUE(vendor_id, name)
        );
        CREATE INDEX IF NOT EXISTS idx_dm_vendor ON device_models(vendor_id);
        CREATE TABLE IF NOT EXISTS port_templates (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            model TEXT NOT NULL,
            model_id INTEGER DEFAULT NULL,
            port_name TEXT NOT NULL,
            port_type TEXT NOT NULL DEFAULT '网口',
            default_ip TEXT NOT NULL DEFAULT '',
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_by TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            UNIQUE(model, port_name)
        );
        CREATE INDEX IF NOT EXISTS idx_pt_model ON port_templates(model);
        CREATE TABLE IF NOT EXISTS asset_ports (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            asset_code TEXT NOT NULL,
            template_id INTEGER DEFAULT NULL,
            port_name TEXT NOT NULL,
            port_type TEXT NOT NULL DEFAULT '网口',
            ip TEXT NOT NULL DEFAULT '',
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            UNIQUE(asset_code, port_name)
        );
        CREATE INDEX IF NOT EXISTS idx_ap_asset ON asset_ports(asset_code);
        CREATE TABLE IF NOT EXISTS asset_links (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            from_port_id INTEGER NOT NULL,
            to_port_id INTEGER NOT NULL,
            note TEXT NOT NULL DEFAULT '',
            owner TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            UNIQUE(from_port_id),
            UNIQUE(to_port_id)
        );
        ''')
        # 幂等迁移：旧库补状态列与型号列
        cols = {r[1] for r in conn.execute('PRAGMA table_info(assets)').fetchall()}
        if 'status' not in cols:
            conn.execute("ALTER TABLE assets ADD COLUMN status TEXT NOT NULL DEFAULT '在用'")
        if 'model' not in cols:
            conn.execute("ALTER TABLE assets ADD COLUMN model TEXT NOT NULL DEFAULT ''")
        if 'org_id' not in cols:
            conn.execute("ALTER TABLE assets ADD COLUMN org_id INTEGER DEFAULT NULL")
        if 'model_id' not in cols:
            conn.execute("ALTER TABLE assets ADD COLUMN model_id INTEGER DEFAULT NULL")
        pt_cols = {r[1] for r in conn.execute('PRAGMA table_info(port_templates)').fetchall()}
        if 'model_id' not in pt_cols:
            conn.execute("ALTER TABLE port_templates ADD COLUMN model_id INTEGER DEFAULT NULL")
        if 'default_ip' not in pt_cols:
            conn.execute("ALTER TABLE port_templates ADD COLUMN default_ip TEXT NOT NULL DEFAULT ''")
        conn.execute('CREATE INDEX IF NOT EXISTS idx_pt_model_id ON port_templates(model_id)')
        ap_cols = {r[1] for r in conn.execute('PRAGMA table_info(asset_ports)').fetchall()}
        if 'ip' not in ap_cols:
            conn.execute("ALTER TABLE asset_ports ADD COLUMN ip TEXT NOT NULL DEFAULT ''")
        # 旧库回填：把已有型号文本补成「未分类厂商 / 型号」两级记录
        for (mdl,) in conn.execute("SELECT DISTINCT model FROM assets WHERE model <> ''").fetchall():
            if conn.execute('SELECT 1 FROM device_models WHERE name=?', (mdl,)).fetchone():
                continue
            vid_row = conn.execute("SELECT id FROM vendors WHERE name='未分类'").fetchone()
            if not vid_row:
                cur = conn.execute("INSERT INTO vendors (name,created_by,created_at) VALUES ('未分类','',?)", (_now(),))
                vid = cur.lastrowid
            else:
                vid = vid_row[0]
            conn.execute("INSERT INTO device_models (vendor_id,name,created_by,created_at) VALUES (?,?,'',?)",
                         (vid, mdl, _now()))
        conn.execute("UPDATE assets SET model_id=(SELECT id FROM device_models WHERE name=assets.model LIMIT 1) "
                     "WHERE (model_id IS NULL OR model_id='') AND model <> ''")
        conn.execute("UPDATE port_templates SET model_id=(SELECT id FROM device_models WHERE name=port_templates.model LIMIT 1) "
                     "WHERE model_id IS NULL AND model <> ''")
        # 位置细化迁移：旧 location 按 '-' 拆成机房/机柜，然后删除 location 列
        if 'room' not in cols:
            conn.execute("ALTER TABLE assets ADD COLUMN room TEXT NOT NULL DEFAULT ''")
        if 'cabinet' not in cols:
            conn.execute("ALTER TABLE assets ADD COLUMN cabinet TEXT NOT NULL DEFAULT ''")
        if 'u_count' not in cols:
            conn.execute("ALTER TABLE assets ADD COLUMN u_count TEXT NOT NULL DEFAULT ''")
        if 'location' in cols:
            for row in conn.execute('SELECT code, location FROM assets').fetchall():
                parts = str(row[1] or '').split('-', 1)
                room = parts[0].strip() if parts else ''
                cabinet = parts[1].strip() if len(parts) > 1 else ''
                conn.execute('UPDATE assets SET room=?, cabinet=? WHERE code=?', (room, cabinet, row[0]))
            try:
                conn.execute('ALTER TABLE assets DROP COLUMN location')
            except sqlite3.OperationalError:
                pass  # 旧 SQLite 不支持 DROP COLUMN 时保留列，但代码不再使用
        ship_cols = {r[1] for r in conn.execute('PRAGMA table_info(shipments)').fetchall()}
        if 'model' not in ship_cols:
            conn.execute("ALTER TABLE shipments ADD COLUMN model TEXT NOT NULL DEFAULT ''")
        conn.commit()
    finally:
        conn.close()


def _row_asset(r):
    if not r:
        return None
    d = dict(r)
    d['custom'] = _jload(d.get('custom'), {})
    d['locValues'] = _jload(d.get('loc_values'), {})
    d.pop('loc_values', None)
    return d


def list_assets(owners):
    """owners 为 None 表示全部资产；否则可按字符串或用户列表过滤。"""
    conn = _connect()
    try:
        if owners is None:
            rows = conn.execute('SELECT * FROM assets ORDER BY created_at DESC').fetchall()
        else:
            names = [owners] if isinstance(owners, str) else list(owners)
            if not names:
                return []
            marks = ','.join('?' for _ in names)
            rows = conn.execute('SELECT * FROM assets WHERE owner IN (' + marks + ') ORDER BY created_at DESC', names).fetchall()
        return [_row_asset(r) for r in rows]
    finally:
        conn.close()


def get_asset(code, owner=None):
    conn = _connect()
    try:
        r = conn.execute('SELECT * FROM assets WHERE code=?', (code,)).fetchone()
        d = _row_asset(r)
        if d is None:
            return None
        if owner is not None:
            names = [owner] if isinstance(owner, str) else list(owner)
            if d.get('owner') not in names:
                return None
        return d
    finally:
        conn.close()


def create_asset(data, owner):
    now = _now()
    conn = _connect()
    try:
        conn.execute('''INSERT INTO assets
            (code, owner, org, org_id, name, type, model, model_id, in_type, room, cabinet, u_count, operator, source, date, custom, loc_values, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)''', (
            data['code'], owner, data.get('org', ''), data.get('org_id'), data['name'], data.get('type', ''),
            data.get('model', ''), data.get('model_id'), data.get('in_type', '采购入库'),
            data.get('room', ''), data.get('cabinet', ''), data.get('u_count', ''),
            data.get('operator', ''), data.get('source', ''), data.get('date', ''),
            _jdump(data.get('custom')), _jdump(data.get('loc_values')), now, now))
        conn.commit()
    finally:
        conn.close()
    return get_asset(data['code'], owner)


def update_asset(code, owner, changes):
    allowed = {'name', 'org', 'org_id', 'type', 'model', 'model_id', 'in_type', 'room', 'cabinet', 'u_count', 'operator', 'source', 'date', 'custom', 'loc_values', 'status'}
    fields = []
    vals = []
    for k, v in changes.items():
        if k not in allowed:
            continue
        fields.append(k + '=?')
        vals.append(_jdump(v) if k in ('custom', 'loc_values') else (v or ''))
    if not fields:
        return get_asset(code, owner)
    fields.append('updated_at=?')
    vals.append(_now())
    vals.extend([code, owner])
    conn = _connect()
    try:
        conn.execute('UPDATE assets SET ' + ','.join(fields) + ' WHERE code=? AND owner=?', vals)
        conn.commit()
    finally:
        conn.close()
    return get_asset(code, owner)


def delete_asset(code, owner, keep_lifecycle=False):
    """删除资产。keep_lifecycle=True 时保留流转历史（用于出库在途场景）。"""
    conn = _connect()
    try:
        n = conn.execute('DELETE FROM assets WHERE code=? AND owner=?', (code, owner)).rowcount
        conn.execute('DELETE FROM attachments WHERE owner_type=? AND owner_id=?', ('asset', code))
        if not keep_lifecycle:
            conn.execute('DELETE FROM lifecycle WHERE asset_code=?', (code,))
        conn.commit()
        return n > 0
    finally:
        conn.close()


def add_life_event(asset_code, ev):
    conn = _connect()
    try:
        conn.execute('''INSERT INTO lifecycle
            (asset_code, type, title, time, place, from_who, to_who, person, note, changes, ts)
            VALUES (?,?,?,?,?,?,?,?,?,?,?)''', (
            asset_code, ev.get('type', ''), ev.get('title', ''), ev.get('time', ''),
            ev.get('place', ''), ev.get('from', ''), ev.get('to', ''), ev.get('person', ''),
            ev.get('note', ''), _jdump(ev.get('changes') or []), ev.get('ts', 0)))
        conn.commit()
    finally:
        conn.close()


def list_life(asset_code):
    conn = _connect()
    try:
        rows = conn.execute('SELECT * FROM lifecycle WHERE asset_code=? ORDER BY ts ASC, id ASC', (asset_code,)).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d['changes'] = _jload(d.get('changes'), [])
            d.pop('asset_code', None)
            out.append(d)
        return out
    finally:
        conn.close()


def create_shipment(ship):
    conn = _connect()
    try:
        conn.execute('''INSERT INTO shipments
            (id, code, name, type, model, from_user, from_org, from_operator, to_user, to_org, date, note, status, custom_values, created_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)''', (
            ship['id'], ship['code'], ship['name'], ship.get('type', ''), ship.get('model', ''),
            ship['from_user'], ship.get('from_org', ''), ship.get('from_operator', ''),
            ship['to_user'], ship.get('to_org', ''), ship.get('date', ''), ship.get('note', ''),
            'pending', _jdump(ship.get('custom_values')), _now()))
        conn.commit()
    finally:
        conn.close()


def list_shipments(user, direction):
    col = 'to_user' if direction == 'incoming' else 'from_user'
    conn = _connect()
    try:
        rows = conn.execute('SELECT * FROM shipments WHERE ' + col + '=? ORDER BY created_at DESC', (user,)).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d['customValues'] = _jload(d.get('custom_values'), {})
            d.pop('custom_values', None)
            out.append(d)
        return out
    finally:
        conn.close()


def _shipments_for(users, direction):
    """按用户集合查单据；None 表示全部。"""
    col = 'to_user' if direction == 'incoming' else 'from_user'
    conn = _connect()
    try:
        if users is None:
            rows = conn.execute('SELECT * FROM shipments ORDER BY created_at DESC').fetchall()
        else:
            names = [users] if isinstance(users, str) else list(users)
            if not names:
                return []
            marks = ','.join('?' for _ in names)
            rows = conn.execute('SELECT * FROM shipments WHERE ' + col + ' IN (' + marks + ') ORDER BY created_at DESC', names).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d['customValues'] = _jload(d.get('custom_values'), {})
            d.pop('custom_values', None)
            out.append(d)
        return out
    finally:
        conn.close()


def get_shipment(sid):
    conn = _connect()
    try:
        r = conn.execute('SELECT * FROM shipments WHERE id=?', (sid,)).fetchone()
        if not r:
            return None
        d = dict(r)
        d['customValues'] = _jload(d.get('custom_values'), {})
        d.pop('custom_values', None)
        return d
    finally:
        conn.close()


def receive_shipment(sid, user, expect_user):
    """原子接收：只有 pending 且接收方匹配才成功，防重复接收。"""
    conn = _connect()
    try:
        conn.execute('BEGIN IMMEDIATE')
        r = conn.execute('SELECT * FROM shipments WHERE id=?', (sid,)).fetchone()
        if not r or r['status'] != 'pending' or r['to_user'] != expect_user:
            conn.rollback()
            return None
        conn.execute('UPDATE shipments SET status=?, received_at=?, received_by=? WHERE id=?',
                     ('received', _now(), user, sid))
        conn.commit()
        return get_shipment(sid)
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def add_attachment(owner_type, owner_id, filename, mime, size, path, uploader):
    conn = _connect()
    try:
        cur = conn.execute('''INSERT INTO attachments
            (owner_type, owner_id, filename, mime, size, path, uploader, created_at)
            VALUES (?,?,?,?,?,?,?,?)''',
            (owner_type, owner_id, filename, mime, size, path, uploader, _now()))
        conn.commit()
        return cur.lastrowid
    finally:
        conn.close()


def list_attachments(owner_type, owner_id):
    conn = _connect()
    try:
        rows = conn.execute('''SELECT id, filename, mime, size, path, uploader, created_at
            FROM attachments WHERE owner_type=? AND owner_id=? ORDER BY id''', (owner_type, owner_id)).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def get_attachment(aid):
    conn = _connect()
    try:
        r = conn.execute('SELECT * FROM attachments WHERE id=?', (aid,)).fetchone()
        return dict(r) if r else None
    finally:
        conn.close()


def delete_attachment(aid):
    conn = _connect()
    try:
        n = conn.execute('DELETE FROM attachments WHERE id=?', (aid,)).rowcount
        conn.commit()
        return n > 0
    finally:
        conn.close()


def get_home_stats(owners, org_scope=None, owner_org=None, chart_org_scope=None, province_of_owner=None):
    """首页聚合。owners 为可见用户范围；org_scope 为可展示组织 {id:name}；owner_org 为 {用户名: org_id}；
    chart_org_scope 为组织图范围 {id:name}（自己+直接下级）；province_of_owner 为 {用户名: 省份}。"""
    assets = list_assets(owners)
    if chart_org_scope is None:
        chart_org_scope = org_scope or {}
    status_counts = {s: 0 for s in ASSET_STATUSES}
    org_counts = {}
    province_counts = {}
    type_counts = {}
    loc_counts = {}
    month_counts = {}
    attention = []

    for a in assets:
        st = a.get('status') or '在用'
        if st not in status_counts:
            status_counts[st] = 0
        status_counts[st] += 1
        typ = (a.get('type') or '').strip() or '未分类'
        room = (a.get('room') or '').strip()
        cabinet = (a.get('cabinet') or '').strip()
        loc = (room + ('-' + cabinet if cabinet else '')) or '未指定'
        loc_counts_key = room or '未指定'
        type_counts[typ] = type_counts.get(typ, 0) + 1
        loc_counts[loc_counts_key] = loc_counts.get(loc_counts_key, 0) + 1
        month = (a.get('date') or '')[:7]
        if month:
            month_counts[month] = month_counts.get(month, 0) + 1
        oid = a.get('org_id') or (owner_org or {}).get(a.get('owner'))
        if oid in chart_org_scope:
            org_counts[oid] = org_counts.get(oid, 0) + 1
        province = (province_of_owner or {}).get(a.get('owner')) or '未登记地区'
        province_counts[province] = province_counts.get(province, 0) + 1
        if st in ('维修中', '故障'):
            attention.append({
                'kind': 'repair' if st == '维修中' else 'fault',
                'level': 'warn' if st == '维修中' else 'danger',
                'order': 0 if st == '故障' else 1,
                'code': a.get('code', ''), 'name': a.get('name', ''),
                'title': ('设备故障：' if st == '故障' else '设备待维修：') + (a.get('name') or ''),
                'detail': '位置：' + loc + ' · 状态：' + st,
                'status': st
            })

    incoming = [s for s in _shipments_for(owners, 'incoming') if s.get('status') == 'pending']
    for s in incoming:
        attention.append({
            'kind': 'transfer', 'level': 'info', 'order': 2,
            'code': s.get('code', ''), 'name': s.get('name', ''), 'sid': s.get('id', ''),
            'title': '资产已转移给你：' + (s.get('name') or ''),
            'detail': '来自 ' + (s.get('from_user') or '未知') + ' · ' + (s.get('created_at') or ''),
            'status': '待接收'
        })
    outgoing = [s for s in _shipments_for(owners, 'outgoing') if s.get('status') == 'pending']
    for s in outgoing:
        attention.append({
            'kind': 'outgoing', 'level': 'info', 'order': 3,
            'code': s.get('code', ''), 'name': s.get('name', ''), 'sid': s.get('id', ''),
            'title': '调拨在途：' + (s.get('name') or ''),
            'detail': '发给 ' + (s.get('to_user') or '未知') + ' · ' + (s.get('created_at') or ''),
            'status': '待对方接收'
        })
    attention.sort(key=lambda x: (x['order'], x.get('title', '')))

    recent = []
    conn = _connect()
    try:
        if owners is None:
            rows = conn.execute('''SELECT l.type, l.title, l.time, l.place, l.person, l.note, l.ts, l.asset_code
                FROM lifecycle l JOIN assets a ON a.code = l.asset_code
                ORDER BY l.ts DESC, l.id DESC LIMIT 12''').fetchall()
        else:
            names = [owners] if isinstance(owners, str) else list(owners)
            if not names:
                rows = []
            else:
                marks = ','.join('?' for _ in names)
                rows = conn.execute('''SELECT l.type, l.title, l.time, l.place, l.person, l.note, l.ts, l.asset_code
                    FROM lifecycle l JOIN assets a ON a.code = l.asset_code
                    WHERE a.owner IN (''' + marks + ''') ORDER BY l.ts DESC, l.id DESC LIMIT 12''', names).fetchall()
        for r in rows:
            d = dict(r)
            d['code'] = d.pop('asset_code', '')
            recent.append(d)
    finally:
        conn.close()

    types = sorted(type_counts.items(), key=lambda kv: (-kv[1], kv[0]))
    locations = sorted(loc_counts.items(), key=lambda kv: (-kv[1], kv[0]))[:10]
    months = sorted(month_counts.items())[-6:]
    return {
        'total': len(assets),
        'statuses': ASSET_STATUSES,
        'status_counts': status_counts,
        'types': [{'label': k, 'value': v} for k, v in types],
        'locations': [{'label': k, 'value': v} for k, v in locations],
        'months': [{'label': k, 'value': v} for k, v in months],
        'org_counts': [{'id': oid, 'label': name, 'value': org_counts.get(oid, 0)}
                       for oid, name in chart_org_scope.items()],
        'province_counts': [{'label': k, 'value': v}
                            for k, v in sorted(province_counts.items(), key=lambda kv: (-kv[1], kv[0]))],
        'incoming_count': len(incoming),
        'outgoing_count': len(outgoing),
        'attention': attention,
        'recent': recent,
    }


def list_asset_columns():
    """自定义列配置（所有登录用户可读，仅超管可写）。"""
    conn = _connect()
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute('SELECT id,name,type,options,created_by,created_at FROM asset_columns ORDER BY id').fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d['options'] = _jload(d.get('options'), [])
            out.append(d)
        return out
    finally:
        conn.close()


def create_asset_column(name, typ='text', options=None, created_by=''):
    """新增自定义列。typ 仅 text/select；select 必须有选项。"""
    name = str(name or '').strip()
    if not name or len(name) > 30:
        return False, '列名需在 1-30 字符', None
    if typ not in ('text', 'select'):
        return False, '列类型只能是文本或下拉', None
    opts = []
    if typ == 'select':
        opts = [str(x).strip() for x in (options or []) if str(x).strip()][:50]
        if not opts:
            return False, '下拉列至少需要一个选项', None
    conn = _connect()
    try:
        if conn.execute('SELECT 1 FROM asset_columns WHERE name=?', (name,)).fetchone():
            return False, '列名已存在', None
        cur = conn.execute(
            'INSERT INTO asset_columns (name,type,options,created_by,created_at) VALUES (?,?,?,?,?)',
            (name, typ, _jdump(opts) if opts else '[]', created_by, _now()))
        conn.commit()
        return True, '已创建', cur.lastrowid
    except sqlite3.IntegrityError:
        return False, '列名已存在', None
    finally:
        conn.close()


def delete_asset_column(cid):
    """删除列定义；资产里已填的值保留，重建同名列可恢复。"""
    conn = _connect()
    try:
        cur = conn.execute('DELETE FROM asset_columns WHERE id=?', (cid,))
        conn.commit()
        return cur.rowcount > 0
    finally:
        conn.close()


def list_location_options(owner):
    """当前用户可见的机房/机柜选项：自己的 + 超管维护的全局选项（owner=''）。"""
    conn = _connect()
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute(
            'SELECT id, owner, kind, value FROM asset_location_options '
            'WHERE owner=? OR owner=? ORDER BY kind, id', (owner, '')).fetchall()
        out = {'room': [], 'cabinet': []}
        for r in rows:
            out.setdefault(r['kind'], []).append(dict(r))
        return out
    finally:
        conn.close()


def create_location_option(owner, kind, value, is_global=False):
    if kind not in ('room', 'cabinet'):
        return False, '选项类型无效', None
    value = str(value or '').strip()
    if not value or len(value) > 50:
        return False, '选项值需在 1-50 字符', None
    who = '' if is_global else owner
    conn = _connect()
    try:
        cur = conn.execute(
            'INSERT INTO asset_location_options (owner, kind, value, created_at) VALUES (?,?,?,?)',
            (who, kind, value, _now()))
        conn.commit()
        return True, '已添加', cur.lastrowid
    except sqlite3.IntegrityError:
        return False, '选项已存在', None
    finally:
        conn.close()


def delete_location_option(oid, owner, is_super=False):
    conn = _connect()
    try:
        row = conn.execute('SELECT owner FROM asset_location_options WHERE id=?', (oid,)).fetchone()
        if not row:
            return False, '选项不存在'
        if row[0] != owner and not (is_super and row[0] == ''):
            return False, '无权删除该选项'
        conn.execute('DELETE FROM asset_location_options WHERE id=?', (oid,))
        conn.commit()
        return True, '已删除'
    finally:
        conn.close()


def list_field_configs():
    """字段属性配置（所有登录用户可读）。"""
    conn = _connect()
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute('SELECT * FROM asset_field_config ORDER BY name').fetchall()
        out = {}
        for r in rows:
            d = dict(r)
            d['options'] = _jload(d.get('options'), [])
            out[d['name']] = d
        return out
    finally:
        conn.close()


def save_field_config(name, dropdown, required, enabled, options):
    name = str(name or '').strip()
    if not name or len(name) > 30:
        return False, '字段名无效'
    opts = [str(x).strip() for x in (options or []) if str(x).strip()][:100]
    conn = _connect()
    try:
        conn.execute('''INSERT OR REPLACE INTO asset_field_config
            (name, dropdown, required, enabled, options) VALUES (?,?,?,?,?)''',
            (name, 1 if dropdown else 0, 1 if required else 0, 1 if enabled else 0, _jdump(opts)))
        conn.commit()
        return True, '已保存'
    finally:
        conn.close()


# ---------- 设备接线表（厂商 → 型号 → 端口模板 → 端口实例 → 连接） ----------
PORT_TYPES = ['网口', '光口', '管理口', '电源口', '其他']


def list_vendors():
    conn = _connect()
    conn.row_factory = sqlite3.Row
    try:
        return [dict(r) for r in conn.execute(
            'SELECT v.*, (SELECT COUNT(*) FROM device_models d WHERE d.vendor_id=v.id) AS model_count '
            'FROM vendors v ORDER BY v.name, v.id').fetchall()]
    finally:
        conn.close()


def create_vendor(name, created_by=''):
    name = str(name or '').strip()
    if not name:
        return False, '厂商名称不能为空', None
    conn = _connect()
    try:
        row = conn.execute('SELECT id FROM vendors WHERE name=?', (name,)).fetchone()
        if row:
            return True, '厂商已存在', row[0]
        cur = conn.execute('INSERT INTO vendors (name,created_by,created_at) VALUES (?,?,?)',
                           (name, created_by, _now()))
        conn.commit()
        return True, '已添加', cur.lastrowid
    finally:
        conn.close()


def list_models():
    conn = _connect()
    conn.row_factory = sqlite3.Row
    try:
        return [dict(r) for r in conn.execute('''
            SELECT d.*, v.name AS vendor_name,
                   (SELECT COUNT(*) FROM port_templates p WHERE p.model_id=d.id) AS port_count
            FROM device_models d JOIN vendors v ON v.id=d.vendor_id
            ORDER BY v.name, d.name, d.id''').fetchall()]
    finally:
        conn.close()


def create_model(vendor, name, created_by=''):
    """vendor 可为厂商 id 或名称；名称不存在时自动创建。返回 (ok,msg,model_id,vendor_id)。"""
    name = str(name or '').strip()
    if not name:
        return False, '型号名称不能为空', None, None
    conn = _connect()
    try:
        try:
            vid = int(vendor)
        except (TypeError, ValueError):
            vid = None
        if vid is None:
            vname = str(vendor or '').strip() or '未分类'
            row = conn.execute('SELECT id FROM vendors WHERE name=?', (vname,)).fetchone()
            vid = row[0] if row else conn.execute(
                'INSERT INTO vendors (name,created_by,created_at) VALUES (?,?,?)',
                (vname, created_by, _now())).lastrowid
        elif not conn.execute('SELECT 1 FROM vendors WHERE id=?', (vid,)).fetchone():
            return False, '厂商不存在', None, None
        row = conn.execute('SELECT id FROM device_models WHERE vendor_id=? AND name=?', (vid, name)).fetchone()
        if row:
            return True, '型号已存在', row[0], vid
        cur = conn.execute(
            'INSERT INTO device_models (vendor_id,name,created_by,created_at) VALUES (?,?,?,?)',
            (vid, name, created_by, _now()))
        conn.commit()
        return True, '已添加', cur.lastrowid, vid
    finally:
        conn.close()


def delete_model(mid):
    conn = _connect()
    try:
        conn.execute('DELETE FROM port_templates WHERE model_id=?', (mid,))
        conn.execute('UPDATE assets SET model_id=NULL WHERE model_id=?', (mid,))
        conn.execute('DELETE FROM device_models WHERE id=?', (mid,))
        conn.commit()
        return True, '已删除'
    finally:
        conn.close()


def list_port_templates():
    conn = _connect()
    conn.row_factory = sqlite3.Row
    try:
        return [dict(r) for r in conn.execute('''
            SELECT p.*, d.name AS model_name, v.name AS vendor_name
            FROM port_templates p
            LEFT JOIN device_models d ON d.id=p.model_id
            LEFT JOIN vendors v ON v.id=d.vendor_id
            ORDER BY v.name, d.name, p.sort_order, p.id''').fetchall()]
    finally:
        conn.close()


def create_port_template(model, port_name, port_type='网口', created_by='', model_id=None, default_ip=''):
    port_name = str(port_name or '').strip()
    if not port_name:
        return False, '端口名不能为空', None
    if port_type not in PORT_TYPES:
        return False, '端口类型无效', None
    conn = _connect()
    try:
        mid = model_id
        mdl = str(model or '').strip()
        if mid:
            row = conn.execute('SELECT name FROM device_models WHERE id=?', (mid,)).fetchone()
            if not row:
                return False, '型号不存在', None
            mdl = row[0]
        if not mdl:
            return False, '型号不能为空', None
        if not mid:
            row = conn.execute('SELECT id FROM device_models WHERE name=? ORDER BY id LIMIT 1', (mdl,)).fetchone()
            mid = row[0] if row else None
        order = conn.execute(
            'SELECT COALESCE(MAX(sort_order),0)+1 FROM port_templates WHERE model=?', (mdl,)).fetchone()[0]
        cur = conn.execute(
            'INSERT INTO port_templates (model,model_id,port_name,port_type,default_ip,sort_order,created_by,created_at) '
            'VALUES (?,?,?,?,?,?,?,?)',
            (mdl, mid, port_name, port_type, str(default_ip or '').strip(), order, created_by, _now()))
        conn.commit()
        return True, '已添加', cur.lastrowid
    except sqlite3.IntegrityError:
        return False, '该型号下端口名已存在', None
    finally:
        conn.close()


def delete_port_template(tid):
    conn = _connect()
    try:
        conn.execute('DELETE FROM port_templates WHERE id=?', (tid,))
        conn.commit()
        return True, '已删除'
    finally:
        conn.close()


def generate_ports_for_asset(asset_code, model='', model_id=None):
    """按型号模板为设备生成端口（幂等，不重复建已有端口），模板默认 IP 会带入。"""
    conn = _connect()
    try:
        row = conn.execute('SELECT model, model_id FROM assets WHERE code=?', (asset_code,)).fetchone()
        mdl = str(model or (row[0] if row else '') or '').strip()
        mid = model_id or (row[1] if row else None)
        if mid:
            r = conn.execute('SELECT name FROM device_models WHERE id=?', (mid,)).fetchone()
            if r:
                mdl = r[0]
        if not mdl:
            return 0
        if mid:
            tpls = conn.execute(
                'SELECT * FROM port_templates WHERE model_id=? ORDER BY sort_order,id', (mid,)).fetchall()
        else:
            tpls = conn.execute(
                'SELECT * FROM port_templates WHERE model=? ORDER BY sort_order,id', (mdl,)).fetchall()
        n = 0
        for t in tpls:
            if conn.execute('SELECT 1 FROM asset_ports WHERE asset_code=? AND port_name=?',
                            (asset_code, t['port_name'])).fetchone():
                continue
            conn.execute(
                'INSERT INTO asset_ports (asset_code,template_id,port_name,port_type,ip,sort_order,created_at) '
                'VALUES (?,?,?,?,?,?,?)',
                (asset_code, t['id'], t['port_name'], t['port_type'],
                 t['default_ip'] or '', t['sort_order'], _now()))
            n += 1
        conn.commit()
        return n
    finally:
        conn.close()


def list_asset_ports(asset_code=None):
    conn = _connect()
    conn.row_factory = sqlite3.Row
    try:
        sql = '''SELECT ap.*, a.name AS asset_name, a.model AS asset_model,
                        a.room, a.cabinet, v.name AS vendor_name, d.name AS model_name,
                        CASE WHEN l.id IS NULL THEN 0 ELSE 1 END AS occupied,
                        l.id AS link_id,
                        CASE WHEN l.from_port_id = ap.id THEN ta.name ELSE fa.name END AS peer_asset,
                        CASE WHEN l.from_port_id = ap.id THEN tp.port_name ELSE fp.port_name END AS peer_port,
                        CASE WHEN l.from_port_id = ap.id THEN tp.ip ELSE fp.ip END AS peer_ip
                 FROM asset_ports ap
                 JOIN assets a ON a.code = ap.asset_code
                 LEFT JOIN device_models d ON d.id = a.model_id
                 LEFT JOIN vendors v ON v.id = d.vendor_id
                 LEFT JOIN asset_links l ON l.from_port_id = ap.id OR l.to_port_id = ap.id
                 LEFT JOIN asset_ports fp ON fp.id = l.from_port_id
                 LEFT JOIN asset_ports tp ON tp.id = l.to_port_id
                 LEFT JOIN assets fa ON fa.code = fp.asset_code
                 LEFT JOIN assets ta ON ta.code = tp.asset_code'''
        args = []
        if asset_code:
            sql += ' WHERE ap.asset_code = ?'
            args.append(asset_code)
        sql += ' ORDER BY a.room, a.cabinet, ap.asset_code, ap.sort_order, ap.id'
        return [dict(r) for r in conn.execute(sql, args).fetchall()]
    finally:
        conn.close()


def create_asset_port(asset_code, port_name, port_type='网口', ip=''):
    asset_code = str(asset_code or '').strip()
    port_name = str(port_name or '').strip()
    if not asset_code or not port_name:
        return False, '设备和端口名不能为空', None
    if port_type not in PORT_TYPES:
        return False, '端口类型无效', None
    conn = _connect()
    try:
        order = conn.execute(
            'SELECT COALESCE(MAX(sort_order),0)+1 FROM asset_ports WHERE asset_code=?',
            (asset_code,)).fetchone()[0]
        cur = conn.execute(
            'INSERT INTO asset_ports (asset_code,template_id,port_name,port_type,ip,sort_order,created_at) '
            'VALUES (?,NULL,?,?,?,?,?)',
            (asset_code, port_name, port_type, str(ip or '').strip(), order, _now()))
        conn.commit()
        return True, '已添加', cur.lastrowid
    except sqlite3.IntegrityError:
        return False, '该设备已有同名端口', None
    finally:
        conn.close()


def update_asset_port(pid, ip=None, port_name=None, port_type=None):
    conn = _connect()
    try:
        sets, args = [], []
        if ip is not None:
            sets.append('ip=?'); args.append(str(ip or '').strip())
        if port_name is not None:
            n = str(port_name or '').strip()
            if not n:
                return False, '端口名不能为空'
            sets.append('port_name=?'); args.append(n)
        if port_type is not None:
            if port_type not in PORT_TYPES:
                return False, '端口类型无效'
            sets.append('port_type=?'); args.append(port_type)
        if not sets:
            return True, '未修改'
        args.append(pid)
        conn.execute('UPDATE asset_ports SET ' + ','.join(sets) + ' WHERE id=?', args)
        conn.commit()
        return True, '已保存'
    except sqlite3.IntegrityError:
        return False, '该设备已有同名端口'
    finally:
        conn.close()


def delete_asset_port(pid):
    conn = _connect()
    try:
        if conn.execute('SELECT 1 FROM asset_links WHERE from_port_id=? OR to_port_id=?',
                        (pid, pid)).fetchone():
            return False, '该端口已有连接，请先删除连接'
        conn.execute('DELETE FROM asset_ports WHERE id=?', (pid,))
        conn.commit()
        return True, '已删除'
    finally:
        conn.close()


def list_links():
    conn = _connect()
    conn.row_factory = sqlite3.Row
    try:
        return [dict(r) for r in conn.execute('''
            SELECT l.*, fa.code AS from_code, fa.name AS from_name,
                   fa.model AS from_model, fa.operator AS from_operator,
                   fa.org_id AS from_org_id, fa.org AS from_org_text,
                   fp.port_name AS from_port, fp.port_type AS from_type, fp.ip AS from_ip,
                   ta.code AS to_code, ta.name AS to_name,
                   ta.model AS to_model, ta.operator AS to_operator,
                   ta.org_id AS to_org_id, ta.org AS to_org_text,
                   tp.port_name AS to_port, tp.port_type AS to_type, tp.ip AS to_ip
            FROM asset_links l
            JOIN asset_ports fp ON fp.id = l.from_port_id
            JOIN asset_ports tp ON tp.id = l.to_port_id
            JOIN assets fa ON fa.code = fp.asset_code
            JOIN assets ta ON ta.code = tp.asset_code
            ORDER BY l.created_at DESC, l.id DESC''').fetchall()]
    finally:
        conn.close()


def create_link(from_port_id, to_port_id, note='', owner=''):
    try:
        a, b = int(from_port_id), int(to_port_id)
    except (TypeError, ValueError):
        return False, '端口参数无效', None
    if a == b:
        return False, '不能连接同一个端口', None
    conn = _connect()
    try:
        if not conn.execute('SELECT 1 FROM asset_ports WHERE id=?', (a,)).fetchone() or \
           not conn.execute('SELECT 1 FROM asset_ports WHERE id=?', (b,)).fetchone():
            return False, '端口不存在', None
        if conn.execute('SELECT 1 FROM asset_links WHERE from_port_id=? OR to_port_id=? OR from_port_id=? OR to_port_id=?',
                        (a, a, b, b)).fetchone():
            return False, '端口已被占用', None
        cur = conn.execute(
            'INSERT INTO asset_links (from_port_id,to_port_id,note,owner,created_at) VALUES (?,?,?,?,?)',
            (a, b, str(note or '').strip(), owner or '', _now()))
        conn.commit()
        return True, '已连接', cur.lastrowid
    except sqlite3.IntegrityError:
        return False, '端口已被占用', None
    finally:
        conn.close()


def delete_link(lid):
    conn = _connect()
    try:
        conn.execute('DELETE FROM asset_links WHERE id=?', (lid,))
        conn.commit()
        return True, '已断开'
    finally:
        conn.close()


def port_stats():
    conn = _connect()
    try:
        total = conn.execute('SELECT COUNT(*) FROM asset_ports').fetchone()[0]
        used = conn.execute('SELECT COUNT(*) FROM asset_links').fetchone()[0]
        by_type = {}
        for r in conn.execute('SELECT port_type, COUNT(*) FROM asset_ports GROUP BY port_type').fetchall():
            by_type[r[0]] = r[1]
        return {'total': total, 'used': used * 2, 'free': total - used * 2,
                'links': used, 'by_type': by_type}
    finally:
        conn.close()


init_asset_db()
