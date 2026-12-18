# Monitor M

[Monitor](https://github.com/monitor-probe/monitor) 的第三方主题，由 [mghts](https://github.com/mghts) 维护。
提供节点地图、资源与延迟图表、月度预算和到期提醒，支持桌面与手机。

[下载安装](https://github.com/mghts/monitor-theme-jikasei/releases/latest) · [使用说明](GUIDE.md) · [反馈问题](https://github.com/mghts/monitor-theme-jikasei/issues)

![Monitor M 桌面预览，使用演示数据](preview-desktop.png?v=1.51.1)

## 功能

- **节点地图**：桌面端 3D 地球两侧显示国家或地区代码与地点名，手机端隐藏两侧文字和引线。2D 世界地图显示完整国界和节点所在国家的高亮。两种视图均支持全屏查看、缩放、拖动和地区筛选。
- **地图与节点联动**：点节点国旗定位地图，点「返回节点」回到原卡片。悬停信标可高亮列表中同地点的节点，地区筛选后可跳到匹配结果。
- **五种布局**：经典、简约、延迟、详细、紧凑，访客可自行切换。
- **交互反馈**：卡片和按钮轻按反馈，资源条平滑更新，筛选、排序和布局切换带有短过渡。地图沿较短方向转到选中地点，详情图表切换时曲线淡入，手机长按可看到锁定进度。从详情返回时恢复浏览位置，支持系统的减少动态效果设置。
- **节点标识**：卡片右上角显示单色系统图标，列表和详情显示脱敏后的公网 IPv4 A 段。
- **收藏与置顶**：点击星标收藏常用节点，按需只看收藏。点击图钉可将节点排在当前筛选结果前面，两项偏好保存在本机浏览器。
- **异常筛选**：查看离线节点，或筛出 CPU、内存、硬盘、本周期流量用量达到 90% 的节点。筛选后可直接查看每台节点的异常原因。
- **异常时间线**：完整详情的「资源」页可查看 CPU、内存、硬盘占用达到 90% 的历史时段，按指标筛选并定位峰值。
- **节点对比**：跨分组选取 2～4 台节点，并排查看实时负载、配置、流量和费用，叠加对比资源与同线路延迟曲线。
- **节点排序**：在筛选结果中按名称、状态、到期、资源占用、流量或月均费用双向排列。
- **监控图表**：资源历史、网络延迟、丢包与缺测提示，支持时间范围和延迟线形设置。详情页可同步查看各图读数、锁定时间点和拖选放大。可开启延迟热力图，按线路查看延迟峰值、丢包和缺测，点按色块定位曲线。选区内可按资源指标和可见延迟线路查看最小值、平均值、P95 和最大值。
- **节点概览**：汇总在线状态、流量、网速与资源占用。点击离线台数或最忙节点可直接查看对应列表，也可按架构、虚拟化、操作系统或 CPU 品牌筛选。计费版另显示月度预算，支持筛选最近到期或已过期的节点。
- **费用与续费**：计费版可查看月度和年化预算、未来 7 天与 30 天的续费估算，按到期状态筛选，标记本期已处理或导出清单。
- **外观设置**：默认与 Gruvbox 配色，亮色使用白底，支持固定明暗、随系统或按北京时间自动切换。自定义 CSS 由探针后台的站点设置管理。

纯静态前端，读取 Hub 接口；国旗、地图与图标随主题提供。外币自动折算按需请求每日参考汇率。

## 安装与更新

在 Monitor 后台的主题 GitHub 安装入口填写：

```text
https://github.com/mghts/monitor-theme-jikasei
```

也可以从 [最新 Release](https://github.com/mghts/monitor-theme-jikasei/releases/latest) 下载 `theme.tar.gz`，上传至后台安装。
下载同页的 `theme.tar.gz.sha256` 后，可在文件所在目录校验：

```sh
shasum -a 256 -c theme.tar.gz.sha256
```

主题名称现为 **Monitor M**。原先已从本仓库安装的主题可直接更新，已有主题设置和访客偏好继续保留。
仍使用原作者仓库的实例，需要从上述地址安装一次，后续 GitHub 更新才会跟随本仓库。

## 预览

以下截图均使用演示数据。

<details>
<summary>地图与手机预览</summary>

| 亮色地图 | 暗色地图 |
|:---:|:---:|
| ![亮色地图](preview-globe.png?v=1.41.1) | ![暗色地图](preview-globe-dark.png?v=1.41.1) |

<img src="preview-mobile.png?v=1.56.11" alt="手机列表页" width="260">

</details>

<details>
<summary>五种列表布局</summary>

| 经典 | 简约 |
|:---:|:---:|
| ![经典布局](preview-classic.png?v=1.41.1) | ![简约布局](preview-plain.png?v=1.41.1) |
| **延迟** | **详细（默认）** |
| ![延迟布局](preview-latency.png?v=1.41.1) | ![详细布局](preview-detailed.png?v=1.41.1) |
| **紧凑** | |
| ![紧凑布局](preview-compact.png?v=1.41.1) | |

</details>

## 设置与说明

站点默认值在后台「主题 → 主题设置」中调整。站点名称和站点图标由 Hub 后台管理。
访客切换布局、地图和明暗只影响自己的浏览器。

完整设置、地图操作、预算口径、图表兼容性与开发方法见 [使用说明](GUIDE.md)。
Swap、TCP / UDP 和进程历史依赖 Hub 提供对应字段；旧 Hub 缺少时会隐藏相应图表并提示。

## 来源与许可

本项目基于 [akanotanin/jikasei](https://github.com/akanotanin/monitor-theme-jikasei) 持续维护，
原主题基于 `monitor-theme-default` v1.1.0。感谢原作者 `akanotanin` 与 Monitor 项目的工作。

采用 [MIT License](LICENSE)，保留上游版权与许可。仓库地址和内部安装标识沿用原名，以兼容已有安装与更新。
部分操作系统图标来自采用 CC0 1.0 的 [Simple Icons](https://github.com/simple-icons/simple-icons/blob/develop/LICENSE.md)。
