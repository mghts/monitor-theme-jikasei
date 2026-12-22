# 项目约定

- 使用简体中文沟通；代码标识符、命令、文件名和原始日志保持原语言。
- 当前维护与发布仓库为 `https://github.com/mghts/monitor-theme-jikasei`，默认分支为 `master`。
  `origin` 指向此 fork，`upstream` 保留原作者仓库 `https://github.com/akanotanin/monitor-theme-jikasei`。
- 保留原主题作者 `akanotanin` 的署名、上游来源与 `LICENSE` 中的 MIT 版权和许可。
  安装包的 `theme.json.url`、页脚源码链接及其验收脚本应指向当前 fork。
- 对外名称为 `Monitor M`，由 `mghts` 维护。`theme.json.short`、Hub 配置接口及访客存储键
  继续沿用 `jikasei`，以保留已有安装、站点设置和浏览器偏好；仓库地址不变。

## 接手项目

- 先读本文件与 `README.md`，执行 `git status --short --branch`，确认当前分支、未提交改动及任务范围。
  询问、评审或方案讨论先回答；用户明确要求修改时再编辑文件，避免把讨论变成实现。
- 当前版本从 `package.json`、`theme.json` 和 `package-lock.json` 读取，不在本文件重复维护。
  近期变化查 `git log`；是否已发布、是否为最新版本须核对 GitHub Release 与远端 tag。
- `README.md` 记录简介、安装与预览，`GUIDE.md` 记录完整产品行为、设置和开发发布方法；下列入口及口径用于定位代码、避免回归。
  源码变化后应同步相关说明，不把旧聊天、临时截图或 `/tmp` 报告当作永久状态来源。
- Hub 版本及安装状态不能由主题版本推断。核查兼容性时阅读指定版本的官方发布说明和源码，
  区分源码核对、夹具测试和实际 Hub 验证；匿名接口无权查询时，不宣称已确认线上版本。

## 主要代码入口

| 模块 | 文件入口 |
|---|---|
| 页面、筛选、排序与详情入口 | `src/App.tsx`；`src/components/DetailLoader.tsx`；`src/lib/search.ts`；`src/lib/node-sort.ts`；`src/lib/node-marks.ts` |
| 列表过渡、详情路由与返回定位 | `src/components/NodeTransitions.tsx` |
| 异常节点筛选 | `src/lib/node-issues.ts`；`src/components/NodeIssues.tsx` |
| 节点横向对比 | `src/components/NodeCompare.tsx`；`src/components/ComparePanel.tsx`；`src/components/CompareHistory.tsx` |
| 公开接口、实时更新与降级 | `src/lib/api.ts`；`src/lib/transport.ts` |
| 3D / 2D 地图、流向、信标与地区 | `src/components/Globe.tsx`；`src/components/NodeMapLink.tsx`；`src/lib/globe.ts`；`src/lib/map.ts`；`src/lib/map-flow.ts`；`src/lib/world.ts` |
| 首页节点卡片与延迟图 | `src/components/NodeCard.tsx`；`src/components/Latency.tsx` |
| 详情图表、路径与历史请求 | `src/components/NodeDetail.tsx`；`src/components/Chart.tsx`；`src/components/ChartTooltip.tsx`；`src/components/DetailTimeline.tsx`；`src/lib/chart-path.ts`；`src/lib/resource-history.ts`；`src/lib/history.ts`；`src/lib/ranges.ts` |
| 费用与续费 | `src/components/RenewalDialog.tsx`；`src/lib/renewals.ts` |
| 概览、预算与读数宽度 | `src/components/Summary.tsx`；`src/lib/summary.ts`；`src/lib/money.ts`；`src/lib/speed-history.ts` |
| 自动汇率、离线报价与币种清单 | `src/lib/exchange-rates.ts`；`src/lib/use-exchange-rates.ts`；`src/lib/exchange-rates-snapshot.ts`；`src/lib/currency-codes.ts` |
| 设置、默认值与校验 | `theme.json`；`src/lib/site-settings.ts`；`src/lib/theme-config.ts`；`scripts/check-config.mjs` |
| 构建、主题包与发布 | `package.json`；`scripts/package.mjs`；`scripts/package.test.mjs`；`.github/workflows/release.yml` |

## 必须保留的行为与口径

- 地图默认为旋转的 3D，2D 默认向左循环平移。后台可分别设置每圈秒数，2D 的 `mapPanSeconds` 默认 120，3D 的 `globeSpinSeconds` 默认 48，均支持 1–86400 秒和小数。两种模式分别记住播放偏好，暂停恢复不能跳跃。界面不显示扫掠经线、投影底注和其横线。
  2D/3D 共用离线国界、岸线与国家填充数据。高亮按当前顶部分组节点解析后的国家码计算，
  离线节点计入；地区筛选、搜索与系统条目不缩小高亮范围。国界数据须覆盖 249 个 ISO 两字母代码。
  同地点合并为一个信标，悬停展示全部成员，点击多成员信标先选择节点；信标与命中区随缩放变化。
  3D 在视口宽度大于 720px 时，每个地点一组单行完整地点名、国家或地区代码及引线，按信标高度排成固定的左右两列，两侧代码都靠近球体。720px 及以下的 3D 和所有宽度的 2D 均无地点文字与引线，两种模式均不显示信标台数。
  地图与列表按信标成员 ID 联动，悬停或键盘聚焦只高亮。五种布局点击国旗可临时定位并返回原节点，不改变筛选、排序或旋转偏好。地图关闭或没有落点时不提供定位入口。
  流向可自动跟随实时或 REST 节点快照的 `hub_node_id`、手动指定节点或关闭。旧配置保留手动设置，
  自动模式未确认中心时隐藏连线。同地点共用线路，光点不表示实测流量。
  3D 使用抬离球面的空间弧线；球体遮挡部分用淡虚线，背面中心使用虚线金圈。
  3D 标签列置于空间弧旋转时的最大范围外。线路与光点在引线上方绘制，前方光点仍按对应弧段裁切。
  线路不显示箭头，界面不展示流向说明和独立的流向暂停按钮。
  路线沿最短经度方向在两端纬度范围内连接，避免绕极；高纬度端点仍使用真实坐标。
  未确认城市时展示国家或地区全名，不能把国家坐标当作已确认城市。
  仅确认行政区时保留行政区名称与代表点，不推断具体城市。
  国家代表点覆盖 ISO 3166-1 两字母代码。缺少可用位置的节点归入各组「未定位」，可筛选且无地图信标。
  手动确认按节点 ID 优先于其他位置来源。开启确认模式后，待确认节点显示到国家级或归入「未定位」。
  本地 IP 建议工具只读 Hub 数据库，只为公开节点生成候选，输出中不含原始 IP。
  2D/3D 共用较暗的陆地、岸线及流动线色值；3D 仅在球缘叠加暗影，不加泛白高光。
  默认流动线为灰青色，Gruvbox 为灰绿色，保持明暗模式下的陆海层次与线路对比度。
  地图基准高度 260px，桌面地图与右侧地区面板等宽。地区按节点分组展示，标题独占一行，
  组内桌面三列、720px 及以下两列；同城按组独立计数，点击地区筛选该分组及地区，点击分组标题筛出整组，地图保留当前顶部分组全貌。
  顶部标题为「地区分布」，右侧显示跨所有分页的地区条目总数，标题下直接展示分组。
  分组名使用中等字重，不加底色或左侧竖线，城市行缩进。
  地区列表无内部滚动，按实际高度及分组标题、地区行、间距分页，放不下的完整条目排到下一页。
  桌面以侧栏实际高度决定容量，窄屏列表最多 240px；不能通过隐藏滚动条截掉条目。
  地图筛选生效时，「地区分布」标题旁显示清除图标。翻页不改变地图、流动线和当前筛选。地区或容量变化时纠正页码，不遗留空白页。
  2D/3D 共用相同画布尺寸，缩放只改画布内的投影。3D 标签保持固定字号及字形，超出画布边缘的部分直接裁切；
  2D 默认以 2:1 比例居中铺满可用空间，最窄留白 3px。
  窄屏限制共用画布高度，3D 放大到画布边界为止。密集标签不压缩行距或撑高画布，放不下的文字与引线可省略，信标及点击区域保留。
  鼠标停在画布上可用滚轮缩放，两种模式可上下左右拖动；手机竖向触摸保留页面滚动。
- 隐私模式入口为 `src/lib/node-privacy.ts`。在展示和筛选前处理节点副本，保留地图地点和 ID。隐去的期限不能显示成无期限，历史导出沿用当前显示名。
- 详情历史导出入口为 `src/components/HistoryExport.tsx` 和 `src/lib/history-export.ts`。复用当前页签快照，按时间戳筛选，文件只带节点 ID、名称与对应历史字段。CSV 与续费清单共用 `src/lib/csv.ts` 文本转义。
- 资源异常时间线入口为 `src/components/IncidentTimeline.tsx`，按 `src/lib/resource-history.ts` 中的毫秒时间戳与首页阈值分指标归并，缺测或未提供采样间隔时不跨点推算时长。
- 完整详情延迟热力图入口为 `src/components/LatencyHeatmap.tsx`，按可见线路和实际时间分格，以削峰前的最高有效延迟着色，区分缺测、无响应和含丢包。
- 整页详情按真实时间戳联动资源与延迟。区间统计入口为 `src/components/RangeStats.tsx`，按选区内有效历史读数等权计算，延迟按可见线路使用削峰前读数。相同时间窗口切换页签保留锁定和缩放，缺测不补值。首次查看时按需获取另一类历史，紧凑展开和节点对比不共享状态。
- 延迟线形由同一主题设置同步控制首页、浮层、紧凑展开及详情；连接断点和平滑只改变显示，
  不补造延迟值、不抹去丢包与无响应。削峰是独立选项。
  手机点按延迟图的提示框完整列出当前启用线路，不按屏宽限制条数；保留丢包率、无响应及图例隐藏行为。
- Monitor 1.4.1 增加 `swap_used`、`tcp`、`udp`、`procs` 历史字段。新增序列是区间均值，
  计数由 Hub 取整；零值有效，缺失或非法值保留断点，旧 Hub 缺字段时隐藏对应图并提示。
  TCP / UDP 独立处理缺测、共用一图；计数轴使用整数，Swap 量程覆盖当前容量和历史峰值。
- 概览读数、预算和节点列表共用顶部分组 → 地图筛选 → 搜索 → 系统条目 → 概览快捷筛选 → 只看收藏 → 异常筛选后的结果；地图保留当前顶部分组的全部节点与地区。
  离线、已过期随状态更新，最忙节点、最近到期锁定点击时的节点 ID。空结果也要保留快捷筛选清除入口。
  系统条目按前三层筛选结果计数，筛选与计数共用分类规则。预算排除零价和一次性买断；最近到期独立于价格和汇率，
  排除无有效到期信息及一次性买断。7 天内到期台数在悬停提示中显示，包含今天及第 7 天。
  已过期节点单独提示，不挤占下一台待到期节点；少于 7 天用低饱和棕橙色，少于 3 天用低饱和暗红色，同日到期保留列表顺序。
  计费台数可以少于总节点数，不能为凑齐台数补价格或假汇率。
- 月度预算按周期月数摊销；支持 `1m`–`1200m`。最近到期优先使用 Hub 的 `expires_in`，
  缺少天数时兼容旧 Hub 的 `expires_at`。无效或空周期保留按月付回退。大额读数须检查真实文字宽度，
  不能仅凭取整的 `scrollWidth/clientWidth` 判定未裁切。
- 计费版续费清单沿用首页预算范围，7 天、30 天含首尾，仅计未处理节点下一整期价格。日历按自然月或选定日期展示每台节点的下一次到期，不推演后续周期，已过期和已处理只列明细。处理标记按节点 ID 和到期日保存在访客浏览器，不改变首页预算和到期提醒。
- 收藏与置顶按节点 ID 分别保存在访客浏览器，五种布局共用。只看收藏可与其他筛选叠加，刷新后关闭，空结果仍可退出。
  置顶只影响排序后的列表，两区内部各自保留原顺序。
- 异常按离线、在线 CPU / 内存 / 硬盘占用及有效本周期流量使用率判断，用量阈值为 90%。总台数去重，读数恢复自动移出，空结果可清除。
- 五种布局可跨分组按选取顺序对比 2～4 台节点。完整快照移除的节点不可继续显示。历史按时间戳对齐，各自按桶宽保留断点，延迟按任务 ID 匹配。
- 排序作用于筛选后的节点列表，五种布局共用入口。首次及并列沿用后台顺序，条件和方向保存在访客浏览器。
  八种排序支持双向切换，缺值在两个方向都置底。CPU、内存、磁盘切换方向沿用选中时的读数，「重新排序」更新读数。
  流量按卡片本周期已用字节数，月均费用与预算共用折算口径。
- 汇率为无需密钥的每日参考价，不能称为秒级实时行情；首页不显示独立汇率状态行及来源链接，
  原始报价日期、来源和回退状态保留在月度预算的悬停提示中。
  正常每 6 小时及跨 UTC 日期检查更新，失败 15 分钟后重试；镜像、有效缓存和离线报价按现有顺序回退。
  `CODE=人民币汇率` 的人工值优先；支持范围以币种清单和有效报价为准，缺价明确提示未计入。
  仅需自动折算外币时请求报价，旧日期不能覆盖较新的有效报价。
  请求只获取固定 CNY 基准的完整表，不发送节点信息、价格或认证；保留响应大小、超时、缓存与报价校验。
- 访客偏好存储失败时当前会话仍可用；文本按纯文本展示，不能把节点名称、备注等直接插入 HTML。
  WebSocket 失败或被限流时保留 REST 降级及恢复逻辑。
- 自定义 CSS 在 mghts/monitor Hub v1.13.0 起由「设置 → 站点」统一管理。主题清单不声明该设置，前端仍兼容旧 Hub 中已保存的 `customCss`。

## 检查与浏览器验收

- 发布 workflow 使用 Node.js 24；本机运行时须支持直接执行 `.ts` 和原生 `WebSocket`，并通过相同检查。
  必做命令仍是 `npm run lint`、`npm test`、`npm run check` 和 `npm run package`。
- 在新的空临时副本构建，保留原工作区 `dist/` 与 `release/`。优先独立安装依赖；复用本机依赖时，
  只链接 `node_modules` 的顶层依赖条目，排除 `.tmp`、`.vite`、`.vite-temp`、`.cache`，让副本独立生成缓存。
  不要链接整个 `node_modules`，也不要在复用链接的目录执行会重建依赖的 `npm ci`。
  macOS 打包使用 `COPYFILE_DISABLE=1 npm run package`，避免 AppleDouble 文件混入包。
- 浏览器验收按改动范围选择，需要本机 Chrome / Chromium 和可监听的 localhost 端口。
  以下命令在已构建的临时副本根目录执行；每轮保留独立截图、JSON 报告、日志和浏览器 profile：

  ```sh
  CHART_DIST="$PWD/dist" node tools/verify_detail_charts.mjs
  node tools/verify_summary.mjs 5321
  FX_DIST="$PWD/dist" node tools/verify_exchange_rates.mjs
  DETAIL_DIST="$PWD/dist" node tools/verify_detail_loading.mjs
  ```

  资源 / 延迟图修改选第一项，概览 / 预算 / 筛选 / 读数布局修改选第二项，汇率修改选第三项。
  详情脚本加载或地图关闭时地区筛选修改选第四项；延迟线形与缺桶修改还需运行 `node tools/verify_latency_options.mjs`。
  Summary 从当前目录的 `dist/` 读取，HTTP 端口默认 5321、CDP 为端口 + 4000；占用时换一个同时可用的端口。
  隐私专项可用 `node tools/verify_summary.mjs 5321 --privacy-only`，覆盖五种布局、对比、详情、历史导出和手机切换。
  续费专项可用 `node tools/verify_summary.mjs 5321 --renewals-only`，覆盖整期估算、标记撤销、搜索导出及窄屏操作。
  预算专项可用 `node tools/verify_summary.mjs 5321 --custom-only`，不能省略前面的端口参数。
  异常专项可用 `node tools/verify_summary.mjs 5321 --issues-only`，覆盖分类、叠加筛选、实时恢复和五种布局。
  对比专项可用 `node tools/verify_summary.mjs 5321 --compare-only`，覆盖选择、费用、历史曲线与手机横滑。
  排序专项可用 `node tools/verify_summary.mjs 5321 --sort-only`，覆盖收藏、置顶、实时读数、筛选、持久化、菜单与列表动效、长列表返回定位及减少动态效果设置。
  图表工具可用 `SHOT_DIR` 指定新的证据目录；汇率工具的第一个参数可指定证据父目录。
  Summary 的浏览器覆盖变量为 `CHROME`，汇率工具为 `CHROME_PATH`；图表工具自动查找已列出的浏览器路径。
- 地图配色改动运行 `MAP_CHECK_GROUP=colors node tools/verify_map_controls.mjs`，覆盖四套主题的
  真实填充、2D/3D 色值一致性、线路与光点对比度及桌面/手机截图；可用 `MAP_BASELINE_DIST` 指向旧构建作明度对比。
  流动线相关改动还需运行 `MAP_CHECK_GROUP=flow node tools/verify_map_controls.mjs`。
- 国界和国家高亮改动运行 `MAP_CHECK_GROUP=countries node tools/verify_map_controls.mjs`。
- 地图高度或地区分页改动运行 `MAP_CHECK_GROUP=compact node tools/verify_map_controls.mjs`，
  配合 `MAP_BASELINE_DIST` 对比旧面板高度；同时运行 `MAP_CHECK_GROUP=appearance` 检查缩放与信标。
- 地图与节点联动改动运行 `MAP_CHECK_GROUP=links node tools/verify_map_controls.mjs`，验证全屏进退与触摸、双向高亮、临时定位、跨日期变更线的转向、连续切换、减少动态效果、返回与筛选。
- 2D 自动平移或 2D/3D 每圈秒数改动运行 `MAP_CHECK_GROUP=pan node tools/verify_map_controls.mjs`，检查独立速度与无效配置回退、整圈位移、跨边信标与流动线、暂停恢复和独立偏好。
- 地图鼠标与触摸交互改动运行 `MAP_CHECK_GROUP=gestures node tools/verify_map_controls.mjs`。
- 自适应地区分页修改运行 `MAP_CHECK_GROUP=pagination node tools/verify_map_controls.mjs`，
  保持系统滚动条可见，检查四套主题下所有条目完整可达、无内部滚动，以及 2D/3D 画布尺寸一致。
- 地点解析、手动确认或未定位筛选修改运行 `MAP_CHECK_GROUP=location-confirmation node tools/verify_map_controls.mjs`。
- 本地夹具不需要登录或修改真实 Hub；汇率验收拦截第三方请求，其通过不能证明公开汇率源当前可用。
  线上只读核查与夹具结果分别记录，不能把浏览器模拟当成真实 Hub 版本验证。
- 当前 lint 已有 2 条警告：`tools/verify_latency_range.mjs` 的 `no-useless-escape` 一条，
  `src/App.tsx` 的 `react(set-state-in-effect)` 一条。
  这是交接基线，不是跳过检查或忽略新增告警的许可；以本轮实际输出为准，修复后更新本段。
- 后台主题设置由 Hub 绘制。设置布局或文案改动用新构建的 Hub 后台配合 `tools/verify_settings_dialog.mjs` 验收。

## 每批修改后的发布

- 用户已授权默认在每完成一批修改后发布一个新版本；将完成检查、推送和发布作为这批工作的组成部分。
- 缺陷修复递增 patch，新增兼容功能递增 minor，破坏兼容性的改动递增 major。
  同步 `package.json`、`theme.json`、`package-lock.json` 的版本，使用不带 `v` 的数字 tag `x.x.x`。
- 完成相关回归检查、`npm run lint`、`npm test`、`npm run check`、构建与主题包内容校验后，
  提交并推送 `master` 与数字 tag 至 `origin`，发布 GitHub Release。
- Release 必须包含可安装的 `theme.tar.gz`、版本化主题包与各自的 SHA-256 校验文件；
  确认资产可下载，发布成功后向用户报告版本和链接。检查或发布失败须明确报告，不宣称已完成。
- 发布主题包不自动修改、部署或升级线上探针；线上操作需用户另外明确授权。

## 保留文件与产物

- 不覆盖用户已有改动。修改前阅读相关文件，改动保持集中，保留现有项目风格。
- 禁止直接删除目录或批量删除文件；确有必要时须先列出目标、原因、影响与恢复方式，逐次取得用户明确授权。
- 构建或打包前检查已有 `dist/` 和发布产物。优先在新的空临时副本中验证；
  如需在原工作区重新生成，先将旧产物移动到明确且唯一的备份路径并记录位置，完整保留供恢复。
  不得通过清空输出目录、覆盖或强制重置绕过删除限制。
