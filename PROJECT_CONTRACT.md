# 项目契约 PROJECT_CONTRACT

> 适用：LedgerEditorV5 二次开发。
> 用法：每次让 AI 改代码前，先让它读本文件；新增能力或改了约定后同步更新这里，保持它始终是"唯一事实来源"。
> 目标：让 AI 每次生成的代码都长在同一套骨架上，不重新发明轮子、不破坏既有约定。

## 0. 项目一句话

单机部署的台账管理 Web 应用：Flask + SQLite（6 个库 / WAL）+ Waitress，前端原生 JS 无构建，PyInstaller 打包为桌面程序。当前处于 v5.x 功能迭代（细粒度权限 + 二维码 + 扫码终端 + 资产管理 + 工作台首页）。

**登录后首屏是「台账编辑器」(`/editor`)**，且编辑器主区默认显示内嵌的「工作台首页」视图，不是观测台。`/home` 只重定向到 `/editor`，没有独立首页模板。观测台 `/dashboard` 是独立图表页。编辑器左侧菜单顺序：第一项「首页」（按钮，不跳转）→ 观测台/用户管理/资产管理（按权限）→ 可折叠的「台账列表」分组。

## 1. 技术栈（锁定，未经确认不得升级或引入新依赖）

- Python 3.8+；源码为 UTF-8；项目自带的两份 `.md` 说明文档是 **GBK 编码**（终端显示文件名为乱码），读取时必须指定 `encoding='gbk'`。
- 服务端：Flask（路由 / 模板 / Session）、Waitress（WSGI）、cryptography（自签 HTTPS）。
- 数据库：SQLite3 WAL 模式，6 个独立单文件库。
- 前端：原生 JS + XLSX.js + Chart.js + jsQR + qrcode-gen，**无 npm、无构建步骤**。地图为 Canvas 自绘 + 本地 `china-map.js`/`china-cities.js`/`china-districts.js`（非 ECharts）；省市区级联为 `static/region-data.js`。
- 打包：PyInstaller（`LedgerEditorV5.spec`）。
- `requirements.txt` 仅：`flask>=2.0`、`waitress>=2.1`、`cryptography>=3.4`、`werkzeug>=2.0`。极简是刻意设计。

## 2. 代码结构与职责（新增代码必须落到对应位置）

| 文件 | 职责 | 约束 |
|---|---|---|
| `Main.py` | 入口，`create_app` / `service` 启动 | 不改启动流程除非明确要求 |
| `Service.py` | 全部 HTTP 路由与页面渲染（`create_app` 工厂） | 只做编排、校验、审计；不写复杂数据逻辑，不直接写 SQL |
| `UseSqlite.py` | 台账/用户/组织数据访问层（约 3500 行）：建表 / 迁移 / CRUD / 权限 / 审计 / 附件 / 归档 | 台账与用户数据必须经这里，不要在别处写 SQL |
| `UseAsset.py` | 资产独立数据层（Asset.db）：assets / shipments / lifecycle / attachments，导入即 `init_asset_db()` 幂等迁移 | 资产数据走这里，不要塞进 UseSqlite |
| `Configuration.py` | IP / 端口交互配置、端口检测 | — |
| `path_helper.py` | `resource_path`（只读静态资源）/ `data_path`（可写数据，exe 同级） | 数据文件必须走 `data_path` |
| `scan_apps.py` | 扫码应用配置读写（`scan_apps/<app_id>.json`，每请求现读） | app_id 正则 `^[a-z0-9_]{1,50}$` |
| `backup_scheduler.py` | 数据库定期备份后台线程 | — |
| `cert_helper.py` / `CheckPlatform.py` | 自签证书 / 平台检查 | — |
| `static/*.js` | 前端按功能拆分：`editor-core`、`editor-grid`、`editor-cells`、`editor-ledger`、`editor-members`、`editor-chart`、`editor-qr`、`editor-scan-config`、`file-manager`、`dashboard`、`scan*` 等 | 新功能放对应模块，不要塞进一个巨文件 |
| `templates/*.html` | Jinja2 页面 | — |

命名：Python 用 `snake_case`；前端 JS 用 `camelCase`；路由统一 `/api/...`，返回 JSON。

## 3. 数据模型（6 个库，职责不可混用）

| 库 | 内容 | 管理模块 |
|---|---|---|
| `LedgerEditor.db` | 用户、审计日志、orgs（树）、user_features、成员、权限申请 | UseSqlite.py |
| `Ledger.db` | 台账业务数据（`data` / `column_ids` / `column_options` / `charts` / `cell_actions` 等 JSON 列）、`ledger_members`、`permission_requests`；`ledgers.asset_mirror=1` 表示资产镜像台账（只读） | UseSqlite.py |
| `Archive.db` | 被删行的归档（回收站） | UseSqlite.py |
| `file.db` | 台账附件 BLOB（分块流式下载） | UseSqlite.py |
| `Offline.db` | 离线扫码上传缓存 | UseSqlite.py |
| **`Asset.db`** | 资产 `assets`、调拨 `shipments`、流转 `lifecycle`、附件元数据 `attachments`、自定义列配置 `asset_columns`、厂商 `vendors`、型号 `device_models`、端口模板 `port_templates`、端口实例 `asset_ports`、连接 `asset_links`；附件文件在 `asset_attachments/` | **UseAsset.py** |

关键约定：
- **备份缺口（已知）**：`backup_scheduler.BACKUP_DBS` 只含前 5 库，**不含 Asset.db 与 asset_attachments/**。改备份时优先补上。
- `assets` 字段：`code`(PK)、`owner`(用户名)、`org`(完整路径文本)、`org_id`(orgs.id，可空)、`status`(`ASSET_STATUSES`=在用/闲置/堪用/维修中/故障/报废)、`model_id`(device_models.id，旧库自动迁移回填)、`serial_no`(全局序列号，旧库自动补空列)、`type/model/room/cabinet/u_count/operator/source/date/custom/loc_values`；`shipments.serial_no` 随出库单据快照并在接收时恢复。**`location` 已彻底删除**：旧值按 `-` 拆成机房/机柜，U 数留空；生命周期地点由 `Service._asset_place()` 合成。创建/更新/导入/导出/二维码/首页机房分布图均用新三字段。
- 资产组织归属：`org_id` 必须在 `_asset_org_options()` 内（超管=全部；其余=自己组织及全部后代）；写入时 `org=org_path(org_id)`。可见范围 `_asset_scope()`，写权限仅 owner 本人或超管。旧库只有文本 org，展示时先按 org_id 取路径，否则文本匹配树。
- 台账 `data` 是二维列表，首行是表头，第 0 列固定为 `UUID_SENTINEL = '__uuid__'`。
- 每行首列是 32 位 uuid hex（稳定行标识）；列也有 `column_ids`（uuid）。
- JSON 字段入库前必须经 `UseSqlite.py` 里的规范化 / `_safe_json` 清洗（参考 `Service.py` 的 `_normalize_*` 系列）。
- **禁止物理删除台账业务行**（删行走归档）；**禁止改动已有字段语义**。
- 确需改表结构：写迁移函数并在对应 `init_xxx_db()` 中调用，保证旧库可升级。

## 4. 权限模型（两套并存，必须复用，不得另起一套）

### 4.1 系统级角色（管账号 / 组织 / 功能开关）
- 三类（`SYS_ROLES`）：`super_admin`（超级管理员，管全部）/ `admin`（管理员，管本组织及所有下级组织的人）/ `user`（普通用户）。root 恒为 super_admin。
- 存 `users.role`；组织存 `orgs` 表（树形，`parent_id`，`descendant_org_ids()` 求所有后代）；用户属组织存 `users.org_id`。
- 管理员作用域：`users_in_org_scope(org_id)` 返回本组织及后代的用户；`_managed_usernames()` / `_can_manage_user()` 做越权拦截（超管返回 None=全部）。
- 分级鉴权：`_require_root()`（仅超管）/ `_require_admin()`（超管+管理员）；`/admin` 页与 `/api/admin/*` 按此分级。组织 CRUD 与角色/组织设置仅超管可操作。
- 功能开关：`FEATURE_KEYS`（export/observatory/scan/offline_scan/file_upload）存 `user_features` 表，默认全开；`_feature_allowed()` 在观测台/扫码/离线上传路由拦截，超管管理员恒允许。
- 页面：`/users` 用户管理页（`templates/users.html` + `static/users.js`），侧栏入口按 sys_role 显示（super_admin/admin 可见，普通用户不可见）。
- **登录**：`login_check` 返回 dict（status/role/org_id），写入 session 的 `sys_role`/`org_id`。
- **台账权限代管**：超管/管理员在 `/users` 页用「台账权限」按钮代管用户权限（`/api/admin/users/<u>/ledger-permissions`），管理员限本组织成员；角色只设 manager/member + 10 键逐项勾选。
- **建台账 owner**：`create_ledger()` 直接 INSERT owner 到 ledger_members（不能调 set_ledger_member，它拒绝 owner），否则新建者本人会 403。

### 4.2 台账级权限（管数据）
- 10 个权限键（`PERMISSION_KEYS`）：`data.view`、`data.edit`、`data.delete`、`file.upload`、`file.download`、`qr.generate`、`export`、`member.manage`、`member.approve`、`log.view`。
- 台账角色：`owner` / `manager` / `member`；root/super_admin 绕过所有台账权限。
- `Service.py` 用 `_perm` / `_can_access` / `_can_edit` / `_is_owner` / `_is_manager_or_above` / `_grant_check` 校验。
- 两套权限**互不干扰**：系统角色决定"能不能管账号/用功能"，台账权限决定"能不能看改某本台账的数据"。
- 新增接口的固定顺序：`登录校验` → `get_ledger_by_id` → `对应权限校验` → `业务操作`；失败返回 `{'msg':...}` + 401/403/404/400。
- 每次写操作后调用 `_audit(...)` 留审计。

## 5. 核心机制（改相关代码前必须理解）

- **CSRF**：`before_request` 校验请求头 `X-CSRF-Token`；前端从模板变量 `csrf_token` 取。
- **Session**：`SECRET_KEY` 存 `secret.key`（exe 同级）；`SESSION_COOKIE_SECURE` 由是否 HTTPS 决定。
- **乐观锁**：保存带 `expected_updated_at`，冲突返回 409 + `current_updated_at`。
- **写队列**：`update_ledger` 走后台 writer 线程；繁忙返回 `status='busy'` → HTTP 429 + `Retry-After: 2`。
- **审计异步**：`_audit_writer_loop` 异步落库，避免阻塞请求。
- **备份**：`backup_scheduler` 后台线程，5 档快照（15分钟/时/日/月/年，各留 12 份）。不含 Asset.db 与附件目录。
- **首页视图**：`templates/editor.html` 的 `#homeView` + `static/home.js` 的 `window.HomeView={show,hide,refresh}`；打开台账时 `editor-ledger.js` 调 `hide()`，关闭台账/点侧栏「首页」调 `show()`。数据统一来自 `/api/home/summary` → `UseAsset.get_home_stats()`；新增卡片要三处同步（editor.html + home.css + home.js）并先后端产出数据。
- **图表口径**：状态/组织为环形图（`doughnut`）、资产类型为饼图（`pie`，`drawTypePie`，Top 8 + 其他聚合）、**厂商/型号为多层环形图（`doughnut` 双 dataset，`drawVendorModelPie`）**；**所有图表图例统一放右侧**（`legend.position='right'`）；多层环 **内圈=厂商、外圈=型号**（Chart.js 规则：dataset[0] 画最外圈 → dataset0=型号、dataset1=厂商；改环序必须同步换 dataset 顺序），型号色为厂商同色 60% 透明（`#xxxxxx99`），厂商环为实色；厂商图例用 `legend.labels.generateLabels` 输出「厂商（数量）」，数据来自 `get_home_stats()` 的 `types` 与 `vendor_models`（厂商→型号层级，型号经 `device_models.vendor_id` 归组，未登记归「未分类厂商」）；组织图只统计 `org_self_and_children(session.org_id)`——自己+直接下级一层，超管无 org_id 时按顶级组织及其直接下级，别改回全量后代。
- **地域地图（可缩放 + 三级下钻）**：本地三份数据 `china-map.js`（省界）、`china-cities.js`（市界）、`china-districts.js`（区县中心点），由阿里云 GeoJSON 精简、离线可用，editor.html 三份都要引入。Canvas 自绘，省级/市级边界、区县气泡；滚轮/按钮缩放 0.6–8 倍、拖拽平移、面包屑返回；点击省→市→区县下钻，命中检测需反变换 `(px-tx)/scale`。数据来自 `geo_stats`（省→市→区三级树）+ `province_counts`，口径为资产 owner 的 `users.province/city/district`。不是 ECharts。
- **扫码**：gid 格式 `L<ledger_id>_<32位uuid>`，由 `_resolve_scan_gid` 校验权限与行；动作目前仅支持 `set_value`；追加日志目标必须是关联子台账（`is_child_ledger`）。
- **离线上传**：单批最多 5000 条，`check_offline_exists` 去重。

## 6. 已有能力清单（先复用，不要重复实现）

- 用户注册 / 审批：`register_user` / `approve_user`
- 权限申请审批：`create_permission_request` / `review_permission_request`
- Excel 导入导出：前端 XLSX.js（`static/xlsx.full.min.js`）
- 图表：Chart.js（`static/chart.umd.min.js`），类型 `bar/line/area/pie/doughnut/radar/scatter/loc`
- 二维码：`qrcode-gen.js` / `jsQR.js`
- 附件上传下载：`add_file` / `iter_file_chunks`
- 归档回收站：`list_archived_rows` / `restore_archived_row`
- 态势大屏：`dashboard.html` + `dashboard.js`
- 资产管理：`/assets` + `/api/assets*`（`UseAsset.py`），含入库/调拨/状态/组织归属/附件/流转；顶部入口合并为「出库入库」（弹窗内保留采购入库/接收调拨入库/出库登记三页签，原独立出库登记弹窗已移除）
- 工作台首页：6 统计卡片 + 状态/组织环形图 + 类型/位置柱图 + 入库趋势 + 地域地图 + 待关注告警 + 最近动态 + 快捷入口
- 组织架构树：`/users` 的组织架构 tab，层级卡片展示，支持展开/折叠、重命名、改上级、增删；写操作后必须 `reloadOrgs()` 重拉 `/api/admin/context`
- 全局序列号：`serial_no` 为内置字段，台账默认展示，编辑/批量修改/采购入库/表格导入/导出均支持；出库单据保存快照，接收调拨自动恢复
- 资产全字段编辑：单击/双击资产行打开编辑弹窗（220ms 延迟避免重复）；编码与所属用户只读，其余含入库类型/来源/组织/状态/自定义列均可编辑；**所有登录用户都能打开编辑页**（不属于自己的资产 `editingReadOnly=true` 只读、保存拦截）；弹窗为**三页展示**（`showEditPage()` 切换 `data-edit-page`）：📝基本信息（字段+附件）/ 🔌接线表管理（接口与连接区）/ 🔄生命周期（时间线），打开默认回基本信息页，「保存更新」三页均可用
- 位置选项与字段属性：`asset_location_options` 存机房/机柜/设备状态/资产类型选项（owner='' 为超管全局，其余用户私有），所有用户可增删改自己的、可见「私有+全局」；设备状态默认全局种子为在用/闲置/堪用/维修中/故障/报废，编辑/批量修改/采购入库/接收调拨均为可配置下拉，后端校验允许内置历史值 + 当前可见配置项；资产类型在编辑/批量修改/采购入库中同为可配置下拉（历史值自动保留）；`asset_field_config` 由超管配置 room/cabinet/u_count/status/type 与自定义列的「是否下拉/必填/启用/选项」，普通用户只读；U 数为 1U–60U 多选，存逗号分隔值
- 资产自定义列：`asset_columns` 表（text/select，`created_by` 为归属），列值存 `assets.custom`；所有登录用户可新增自己的列，普通用户可见「自己创建的 + 超管创建的全局列」但只能删自己的，超管可见并可删全部；`GET/POST /api/assets/columns`、`DELETE /api/assets/columns/<id>`，bootstrap 下发当前用户可见的 `columns`/`is_super`；导入映射/模板同样只使用当前用户可见列
- **资产镜像台账（资产 → 台账 单向同步）**：每个用户自动拥有一个专属台账「我的资产台账」（`ledgers.asset_mirror=1`），列固定为编码/名称/厂商型号/序列号/类型/状态/机房/机柜/U数/经办人/来源/入库日期，行 uuid 由资产编码派生（`uuid5`）；同步触发点：资产页 bootstrap、资产增删改/批量修改/批量导入、出库与接收调拨，外加手动 `POST /api/ledgers/asset-mirror/sync`；镜像台账**只读**——owner 成员权限仅留 `data.view`，服务端拒绝 `PUT` 改数据与 `DELETE`，编辑器内强制 `currentCanEdit=false`；台账内不新建资产，行只来自资产侧；仅同步本人名下资产
- 资产批量修改：`POST /api/assets/batch-update`，所有登录用户可改可见范围内资产（不再限 owner）；弹窗按字段勾选提交，批量删除/出库仍限本人并提示跳过
- 表格批量导入增强（流程：下载模板 → 上传 Excel/CSV → 列映射 → 5 行预览 → 预检冲突提醒 → 覆盖/跳过选择 → 出错策略选择 → 结果报告）：标准 Excel 模板下载（列=资产唯一编码/资产名称/厂商/型号/序列号/资产类型/设备状态/机房/机柜/所占U数/经办人/来源/入库日期 + 当前用户可见自定义列，含示例行，前端用 XLSX.js 生成）；`POST /api/assets/import/preview` 预检并返回已有编码冲突；`POST /api/assets/import` 支持 `overwrite` 覆盖/跳过与 `mode=atomic|partial` 整批回滚/部分导入；覆盖只更新非空列并写生命周期，组织默认当前用户组织；厂商/型号不存在自动建档，按模板生成端口但不写默认 IP，无模板则不生成端口；部分导入返回逐行错误报告（行号/编码/名称/原因）；已配置的自定义列自动进入模板、映射、预览与落库（select 校验选项，覆盖空白保留原值）；数据层 `UseAsset.import_asset_rows()` 用单事务 + SQLite SAVEPOINT 保证原子性；覆盖时生命周期记「信息更新」并保存字段前后值
- 资产列表横向滚动：按列数动态设表格 min-width，单元格 nowrap，长文本截断 + title 全文
- 资产页自定义台账：`/assets` 设置面板可新建真实台账、切换台账、就地管理字段（增/改名/删/选项列）、按组织架构邀请成员、删除台账（仅 owner）；字段列表必须跳过索引 0 的 `__uuid__` 内部列
- 台账在资产列表展示：切换下拉时 `state.view` 必须同步为台账 id；`ledgerRowsToObjects()` + `displayCols()` + `displayCellValue()` 负责把台账数据显示成表格，筛选/导出复用 `displayCellValue`；台账视图禁用勾选/批量，不打开资产编辑弹窗
- 组织邀请：`GET /api/orgs/people` 返回可见组织树与同事（超管全部，其余本组织及后代），`view`=`{data.view:1}`，`edit`=6 项数据权限；编辑器成员弹窗仍支持手输用户名
- 设备接线表：`port_templates` 型号端口模板、`asset_ports` 设备端口实例（快照）、`asset_links` 连接（两端端口 ID，唯一约束保证端口不复用）；`/api/cabling/*` 统一接口；端口生成按型号幂等，空闲/占用统计由 `port_stats()` 提供；数据可直接用于未来端口级拓扑图
- **厂商与型号两级表**：`vendors` / `device_models(name,vendor_id,created_by)`，`assets.model_id`、`port_templates.model_id/default_ip`、`asset_ports.ip` 为迁移字段（旧库文本型号回填为「未分类/型号」）；`POST /api/models`、`POST /api/models/vendors`、`POST /api/cabling/templates`、对应 DELETE **全部登录用户可用**（不再限超管）；入库/调拨接收/批量修改用型号选择器（厂商下拉 + 可搜索型号 + ＋ 新增型号弹窗，保存后自动选中），入库提交后按型号模板生成端口并带入默认 IP；支持表格导入（`POST /api/models/import`：vendor/model/port_name/port_type/default_ip，Excel 模板下载）
- **台账接口信息列**：`portSummary(code)` 由 `CABLE.ports` 合成 `网口1(IP)；网口2(IP)；…`，默认列展示，**只显示网口名与 IP，不显示对端**；IP 变化实时同步
- **接线表聚焦视图**：编辑弹窗「接线表管理」页的「打开完整接线表视图」→ `cablingFocusCode` 聚焦单设备只读（顶部聚焦条、统计/端口/连接全过滤、隐藏新增连接等编辑按钮，保留型号模板配置）；`list_links()` 返回两端 code/model/operator/org_id，`Service._links_with_org()` 补组织路径，对端详情卡含 **资产ID/名称/型号/网口/IP/组织/经办人** 七项
- **全局对端端口搜索**：编辑弹窗接线表页的空闲端口用 `.pp` 搜索选择器，数据源 `CABLE.ports` 本身包含全部 owner 的端口；按资产编号/名称/型号/厂商/网口/IP 模糊过滤，支持方向键/回车选择，选中后写隐藏 `data-ep-target` 再提交连接
- **出库资产模糊搜索**：`#outAssetPicker` 在「出库登记」中按资产编号/名称/型号/类型/机房/机柜模糊搜索本人资产，选中写隐藏 `#outAsset` 供 `submitOutbound()` 使用；搜索项悬停由 `:hover` + JS `.hovered` 双保险，接收人 `.tup-user` 同样增强高亮
- 测试数据：演示账号 `model_demo`（密码 `Demo@1234`，名下 6 台 `MODELDEMO-*` 资产、18 端口、3 连接）与超管 `root`（`admin_1qaz!QAZ`），仅本地数据库、未提交；另有历史 `map_test_*` / `MAPTEST-*`

## 7. 二次开发硬性约束

1. 不破坏现有 API 的入参 / 出参结构（前端强依赖）。
2. 不修改 6 个库的已有表结构语义；变更必须走迁移函数。
3. 不在 `Service.py` 写 SQL，不在 `UseSqlite.py` 写路由。
4. 新依赖必须先确认（保持 requirements 极简）。
5. 涉及写操作必须留审计。
6. 每次改动结束必须列出：改动文件清单、影响的路由 / 前端调用、实际验证方式与结果。
7. 数据文件写入 `data_path`，不要用 `resource_path` 写。
8. 小步改动，每步可运行；一次只做一件事。
9. 资产数据只走 `UseAsset.py`/`Asset.db`，台账与用户只走 `UseSqlite.py`；不要混写，同步逻辑需显式定义。
10. 新增首页卡片必须三处同步（editor.html 结构 + home.css 样式 + home.js 渲染），并先在 `get_home_stats()` 产出数据。
11. 改权限/组织可见范围时区分「资产作用域」（owner + org_id）与「台账作用域」（10 键 + 成员表）。
12. 组织树子节点必须用 `<ul class="org-children">` 包 `<li>`（div 会被浏览器拍平）；组织增删改后必须 `reloadOrgs()`，否则树不更新。
13. 资产新增可编辑字段必须三处同步：编辑弹窗控件、`saveEdit` 的 PUT body、`Service.py` 白名单 **和** `UseAsset.update_asset` 的 `allowed`；漏掉数据层白名单会出现"记了变更日志但没落库"。
14. 修改 `static/assets.js` / `static/home.js` 等静态资源时必须同步更新 `templates/*.html` 中对应 `?v=` 版本号，否则客户端可能复用旧 JS，出现"新界面 + 旧逻辑"的假性故障（如型号搜索无响应、图表环序改了却不生效）；改完 JS 必须 `node --check static/xxx.js` 通过再重启服务（历史故障：home.js 少一个闭合括号 → 首页所有图表空白）。
15. **弹窗层叠**：从编辑弹窗内打开的子弹窗（`#locCfgModal` 机房/机柜配置、`#modelAddModal` ＋新增型号、`#tplCfgModal` 型号与端口模板）必须 `z-index` 高于编辑弹窗（`.in-modal`=45，子弹窗=60），否则会被遮挡无法点击。
16. `static/assets.js` 是 IIFE + `'use strict'`：任何跨函数使用的变量必须用 `var` 声明，否则运行到该处直接抛 `ReferenceError`（历史故障：二维码的 `qrTargets`/`qrPreviewUrls` 未声明导致二维码功能整体不可用）。

## 7.1 本机启动与开发约定

```bash
cd /home/ycy/CodeBuddy/zcgl
pip install -r requirements.txt
nohup python3 -c "import Main; Main.service('127.0.0.1', 8765, backend='waitress', use_https=False)" > /tmp/ledger_server.log 2>&1 &
```

- 开发调试端口约定 `127.0.0.1:8765`；`python Main.py` 会交互式询问 IP 和端口。
- Flask `debug=False`，**改代码后必须重启服务**才生效。
- 前端改动用真实浏览器验证（本机可用 agent-browser），后端改动实际发请求核对状态码与数据。

## 8. 上下文文档

项目自带两份 GBK 编码文档（终端文件名为乱码）：
- 技术说明（13 章：架构 / 数据模型 / 权限 / 认证安全 / 核心机制 / API / 前端架构 / 部署打包 / 运维备份 / 性能 / 已知限制 / 故障排查）
- 使用说明（19 章：快速开始 / 登录 / 编辑器 / 台账操作 / 成员权限 / 表格进阶 / 图表 / 二维码 / 大屏 / Excel / 附件 / 回收站 / 扫码等）

遇到不确定的设计意图时，让 AI 用 `encoding='gbk'` 读取它们，不要用 UTF-8 猜测。
