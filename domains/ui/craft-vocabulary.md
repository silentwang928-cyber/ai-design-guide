# UI 材质、构图与动效工程词典（v0.4 · 按需查表）

> **用法**：开工前先看 [GUIDE.md](./GUIDE.md) 定原型与底线；需要精准 CSS 参数或动效实现词时按需查本表。**真实业务页每屏最多选 1 个动效主角 + 1–3 处质感细节**，严禁堆砌。

---

## 一、材质、边界与光影（Material & Border）

| 中文名 | 英文准确词 | 核心参数与写法 | 适用场景 | 避坑 |
| :--- | :--- | :--- | :--- | :--- |
| **发丝分割线与阴影边** | Hairline Divider & Shadow-Border | 结构线：`rgba(0,0,0,0.06–0.09)`（亮）/ `rgba(255,255,255,0.06–0.09)`（暗）；独立面：`box-shadow: 0 0 0 1px rgba(...), 0 4px 12px rgba(0,0,0,0.06)`（影 `≤ 0.08`） | Linear / Vercel / Stripe 工作台、停靠抽屉、行分隔 | 禁高对比实色灰框切满屏幕；交互控件边界另守 `≥ 3:1` |
| **液态玻璃轻用（28 法则）** | Liquid Glass 80/20 | 80% 通透画布 + `backdrop-filter: blur(12–16px) saturate(140%)` + 轻叠层 + `1px` 折光亮边 | **仅限导航条或小浮层**、悬浮胶囊 | **严禁全屏卡片滥用**；须保文字 `≥ 4.5:1` 高对比度 |
| **低眩光硫酸纸顶栏** | Matte Tracing-Paper Bar | `backdrop-filter: blur(10px) saturate(108%)` + 高不透明面（`0.86–0.92`）+ 极轻 `1px` 顶缘内光 | 阅读顶栏、悬浮工具条、目录定位胶囊 | 不做高反差玻璃光晕分散阅读 |
| **深钛黑 1px 顶光边** | Titanium Dark + 1px Specular Rim | 深炭底（`#0D0E11`/`#141518`）+ `inset 0 1px 0 rgba(255,255,255,0.07)` 顶缘微光 | 暗色模式工作台、仪表盘、官网 | 严禁暗色子组件硬编码白底 |
| **单光源双层落地影** | Contact + Ambient Shadow | 左上光源：短接触影（`0 1px 2px`）+ 极轻环境影（`≤ 0.08`） | 弹出层、浮起按钮、阅读纸页 | 不在列表每行套重阴影 |
| **制图点阵桌面（阅读限定）** | Drafting Dot-Grid (Editorial Only) | `22–26px` 极细点阵 + 低饱和环境光（`opacity ≤ 0.08`） | 仅限特定阅读工作台/工程笔记外围 | **严禁当作默认后台套壳底纹**（工具台用纯净画布） |
| **三层实体叠页错层** | Centered Stacked Folio | 主纸页下 2 层居中微缩底层纸页（内缩 `8px/16px`、下错 `6px/12px`） | 阅读卡片、手册、备考工作台 | 窄屏与全览列表态自动收起 |
| **单边彩条防缺口** | Clipped Inset Top Bar | `overflow: hidden` 内 `::before` 绝对定位细条，或 `inset 0 3px 0 var(--accent)` | 弹窗/卡片顶饰条 | 禁圆角容器直接 `border-top/left: 3px` |
| **同心嵌套圆角** | Concentric Border Radius | `内圆角 = 外圆角 − 间距`（如 `10px − 3px = 7px`） | 分段控件、卡片内图、按钮组 | 禁外小内大或内外同圆角挤压 |

---

## 二、构图、对齐与轻可视化（Composition & Visual Anchors）

| 中文名 | 英文准确词 | 核心思路 | 适用场景 | 避坑 |
| :--- | :--- | :--- | :--- | :--- |
| **停靠检视抽屉与无框行列表** | Docked Inspector & Hairline Rows | 全幅发丝线切分扁平摘要带、纯文本行列表与无缝停靠右侧抽屉 | 规则编排、开关控制台、告警路由台 | 禁外圆角白卡里再套独立圆角列表卡片 |
| **6px 信号点 + 无框等宽元信息** | 6px Signal Dot & Borderless Mono Meta | 状态用 `6px` 实心圆点 + 纯文字；方法/路径/区域/版本用无框等宽字色层级排版 | 高密度行列表、日志、部署流水线 | 禁单行堆叠多个描边彩底药丸 |
| **定量 1px 精密 SVG** | Quantitative 1px Precision SVG | 精确比例分段容量条、带刻度与阈值红线的水平标尺、瀑布流甘特条、热力矩阵 | 容量评估、灰度分桶、耗时瀑布、压测分布 | 禁“3–4 个圆角方框 + 箭头”简笔画流程图 |
| **光学视觉对齐** | Optical Alignment & Content-Edge Rail | 对齐内部内容缘（操作栏负边距齐平）、图标齐首行中心、播放三角右移、段首引号悬挂 | 侧栏导航、卡片流、消息操作栏、标题 | 禁机械外框盒对齐导致视觉偏歪 |
| **平衡标题换行** | Balanced Heading Wrap | 短标题启用 `text-wrap: balance` 消除末行孤字 | 标题、弹窗抬头、短摘要 | 勿对长段落正文滥用 |
| **交互点阵矩阵** | Interactive Dot-Matrix Grid | 紧凑微格阵映射掌握状态或分布，支持悬停预览与点击直达 | 学习进度、题库索引、健康度总览 | 保证可点热区并配 `aria-label` |

---

## 三、交互与叙事动效（Motion & Choreography）

### A. 效率工作台与交互组件
| 中文名 | 英文准确词 | 核心参数与写法 | 适用场景 | 避坑 |
| :--- | :--- | :--- | :--- | :--- |
| **单层顺序交接** | Sequential Single-Layer Handover | 旧内容快退（`~65ms`）→ DOM 切换 → 新内容单层滑入（`10–14px`，`180–210ms` `cubic-bezier(0.22,1,0.36,1)`） | 切题、阅读翻页、模式切换 | 禁双层透明文字互相划过产生拖影 |
| **退场后复位滚位** | Scroll-After-Exit | `window.scrollTo(0, 0)` 推迟到旧页退至 `opacity: 0` 后、新页入场前执行 | 长文切题、翻页阅读器 | 禁点击瞬间滚顶导致退场跳闪 |
| **吸顶/吸底定位条 + 边缘遮罩** | Sticky Edge Locator & Fade Scrim | 激活项移出视口时浮现单行定位胶囊（`z-index: 4`）+ `24–28px` `pointer-events: none` 边缘渐隐遮罩（`z-index: 3`） | 侧栏长目录、移动端抽屉导航 | 缺遮罩会导致半行裁切字从缝隙透出 |
| **视口截断高度缓冲** | Viewport-Clamped Height Buffer | WAAPI 测量起止高，超长内容截断在视口底边外 `~72px` 内缓冲，结束后释放 `height: auto` | 展开收起长列表、单题 ↔ 全览 | 禁忘清内联 `height`/`overflow` |
| **高频刹车** | Frequency Brake | 相邻操作间隔 `< 260ms` 跳过过渡瞬达 | 键盘连按、`⌘K`、连点列表 | 禁动画排队卡手 |
| **流体滑动指示器** | Sliding Segmented Thumb | 底层滑块随激活项 `offsetLeft`/`offsetWidth` 平滑 `transform` | 分段控件、侧栏当前项标 | 首次渲染关 `transition` 防首屏乱飞 |
| **物理微压反馈** | Tactile Press Scale | `:active` 微缩 `scale: 0.97`（`75–95ms`），松开 `180ms` 回弹 | 按钮、列表项点击 | 禁夸张放大或乱晃 |
| **悬停预测安全三角** | Safe Triangle | 上一帧坐标与子菜单近侧两角成三角形；指针在内保持不切，移出或停顿 `≥ 300ms` 切换 | 桌面多级悬停菜单（`hover: hover`） | 保持键盘与触控点击行为不变 |
| **分组隔离高亮滑块** | Scoped Group Highlight | 同分组平滑滑动，跨分组淡出再淡入（独立 `view-transition-name`） | 多分组侧边栏、分段设置 | 禁单滑块横扫无关分组标题 |
| **伸缩式文件夹标签（可选）** | Elastic Folder Tab | 选中背板像素定位 `clip-path` + 固定圆角，前缘先到后缘跟进 | 桌面多标签工作区 | 仅作单屏唯一主角，`reduced-motion` 下静切 |

### A2. 进阶侧边栏 6 种动效命名（按气质选 1–2 种，勿堆砌）
| 中文名 | 英文准确词 | 核心表现 | 适用场景 |
| :--- | :--- | :--- | :--- |
| **选中连通凹槽滑动** | Connected Notch | 激活项背景与主内容区无缝连通，上下外圆角反凹槽随切换平滑滑动 | 精致 SaaS 工作台、编辑器 |
| **首页微缩右让抽屉** | Scale-down Drawer | 展开侧栏时主画布微缩圆角向右让位，选好项后画布回弹扑回 | 移动端应用、沉浸式轻量工具 |
| **长菜单悬停展开分组** | Hover-Expand Groups | 侧栏平时紧凑收拢，指针移入分组区平滑展开子项（配安全三角） | 导航层级深的研发后台 |
| **双轨侧栏** | Dual-Rail Sidebar | 左轨固定窄图标切换一级域，右轨动态切换该域次级目录 | 多模块控制台、IDE/IM 工作区 |
| **右推保留左上 Logo** | Right-Push Anchored Collapse | 折叠开关与左上 Logo 原位锚定不动，展开时沿右侧推开主区 | AI 对话侧栏、多栏文档台 |
| **收起图标胶囊** | Collapsed Icon Pill | 侧栏收起为窄图标栏时，当前项高亮块自动收缩为居中的图标胶囊 | 高频窄屏/分屏效率工作台 |

### B. 官网与叙事展示（每屏至多选 1 个主角）
| 中文名 | 英文准确词 | 核心写法与参数 | 适用场景 | 避坑 |
| :--- | :--- | :--- | :--- | :--- |
| **吸顶磨砂导航** | Sticky Frosted Navbar | `position: sticky; top: 0` + 磨砂 + 滚动后显 `1px` 发丝底缘 | 官网、长文阅读、作品集 | 顶栏不过厚侵占首屏 |
| **多层视差滚动** | Multi-Layer Parallax Scroll | CSS `animation-timeline: scroll()` 或 rAF `translate3d` | 官网首屏、叙事专题页 | 效率工具与正文禁用；减动效下静态 |
| **遮罩卷帘展开** | Clip-Path Mask Reveal | `sticky` 视口内 GPU 合成 `clip-path: inset(...)` | 产品发布页 | 全页最多 1 处，锁屏 ≤ 2–3 屏 |
| **滚动柔焦渐显** | Scroll Reveal (Settle) | 进视口下半区微幅上移（`≤ 28px`）+ 淡入，单次触发 | 官网模块介绍 | 禁逐段延迟遮挡阅读 |
| **路径生长叙事** | Scrollytelling SVG Draw | `stroke-dasharray`/`stroke-dashoffset`（`pathLength="1"`）随滚绘制 | 流程拆解、演进时间线 | 须配清晰节点文案 |
| **五槽位滚轮卡片（可选）** | 5-Slot Wheel Card Stack | 5 固定视觉槽位控制位置/高度/透明度与微模糊，顶栏静止 | 作品集精选栈 | 减动效下无模糊瞬切 |

---

## 四、首秒加载与零跳动（Zero-CLS Loading）

| 中文名 | 英文准确词 | 核心写法 | 适用场景 |
| :--- | :--- | :--- | :--- |
| **1:1 预设骨架屏** | 1:1 Aspect-Locked Skeleton | HTML/CSS 阶段锁死 `aspect-ratio` 与容器高（CLS = `0.000`） | 一切异步图片/数据模块 |
| **260ms 快网防闪** | 260ms Anti-Flash Threshold | 延迟 `260ms` 再显现骨架/加载指示，快网直呈真内容 | 异步列表、详情、检索 |
| **大图模糊渐清** | Blur-Up Image Decode | `img.decode()` 完成后取消 `filter: blur()` 柔和合焦 | 官网大图、画廊 |
