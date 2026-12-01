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
ASSET_STATUSES = ['在用', '闲置', '维修中', '故障', '报废']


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
            location TEXT NOT NULL DEFAULT '',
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
        ''')
        # 幂等迁移：旧库补状态列与型号列
        cols = {r[1] for r in conn.execute('PRAGMA table_info(assets)').fetchall()}
        if 'status' not in cols:
            conn.execute("ALTER TABLE assets ADD COLUMN status TEXT NOT NULL DEFAULT '在用'")
        if 'model' not in cols:
            conn.execute("ALTER TABLE assets ADD COLUMN model TEXT NOT NULL DEFAULT ''")
        if 'org_id' not in cols:
            conn.execute("ALTER TABLE assets ADD COLUMN org_id INTEGER DEFAULT NULL")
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
            (code, owner, org, org_id, name, type, model, in_type, location, operator, source, date, custom, loc_values, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)''', (
            data['code'], owner, data.get('org', ''), data.get('org_id'), data['name'], data.get('type', ''),
            data.get('model', ''), data.get('in_type', '采购入库'), data.get('location', ''),
            data.get('operator', ''), data.get('source', ''), data.get('date', ''),
            _jdump(data.get('custom')), _jdump(data.get('loc_values')), now, now))
        conn.commit()
    finally:
        conn.close()
    return get_asset(data['code'], owner)


def update_asset(code, owner, changes):
    allowed = {'name', 'org', 'org_id', 'type', 'model', 'location', 'operator', 'source', 'date', 'custom', 'loc_values', 'status'}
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
        loc = (a.get('location') or '').strip() or '未指定'
        type_counts[typ] = type_counts.get(typ, 0) + 1
        loc_counts[loc] = loc_counts.get(loc, 0) + 1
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


init_asset_db()
