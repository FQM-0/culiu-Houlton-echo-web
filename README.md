# ECHO · 回声（网页版）

> 仓库地址：https://github.com/FQM-0/culiu-Houlton-echo-web
> Unity 原版工程：[culiu-Houlton-echo](https://github.com/FQM-0/culiu-Houlton-echo)

Unity 版 ECHO 的浏览器移植：把原来的第一人称解谜改成 **原生 HTML/CSS/JS + Three.js 前端，Flask 后端**，规则与判定全部搬到了服务端。

## 项目简介

故事发生在 Meridian Annex 地下：建筑只能靠残缺的录音重建自己的房间。玩家拿着录音接收器，把「档案里的旧记录」和「眼前看到的实景」逐条比对，找出被改动的那一处，取回三段记忆，最后排水、通电、走出晨阶。

与 Unity 版最大的区别是**判定权威在服务端**：种子、线索答案、进度位掩码都存在 Flask 进程里，前端只发送「我读了哪一间 / 我报告哪一间 / 我选哪个符号」，改前端代码拿不到答案，也跳不过流程。

## 玩法

| 环节 | 说明 |
| --- | --- |
| 起点 | 静室桌上拿起录音接收器（没有它取不到实景） |
| 证据 | 房间 2–5：先读**档案铭牌/录音**（旧），再用接收器**取样实景**（当前）；房间 6–7 同理（档案卡片 + 展品） |
| 归档 | 房间 2–5 的归档终端：一对房间（2+3、4+5）证据齐全后，报告**被改动过的那一间**才能拿到密钥 |
| 判定 | 房间 6–7 的一致性判定：Same / Different，两件都答对拿到第三块碎片 |
| 对齐 | 共振室：三段记忆齐了，按种子决定的顺序点三个符号 |
| 出口 | 晨阶：先排水、再通电，然后推门离场 |
| 存档 | 每次动作写入 `DATA_DIR/runs.json`，重开浏览器可「继续上次」 |

操作：`WASD` 移动、鼠标视角、`Shift` 快走、`E` 交互、`J` 现场手册、`Esc` 暂停（可调鼠标灵敏度）。

## 技术栈

| 层 | 技术 |
| --- | --- |
| 后端 | Python 3 + Flask 3.1（权威校验、种子生成、存档）+ gunicorn（线上） |
| 前端 | 原生 HTML / CSS / JS，无构建步骤 |
| 3D | Three.js（本地 `static/vendor/three.min.js`，不依赖 CDN） |
| 存储 | `DATA_DIR/runs.json`（线程锁 + 临时文件原子替换） |
| 内容 | `seeds/lore.json`：房间、12 条异常定义、记忆文本、符号表 |

## 项目架构

```
ECHO-web/
├── app.py               Flask 入口：路由、规则校验、种子生成、存档读写
├── requirements.txt     flask / werkzeug / gunicorn（版本已锁定）
├── check.py             deploy-kit-v1 部署自检（12 项）
├── seeds/
│   └── lore.json        只读内容：10 个房间、4 条主线索 + 8 件展品异常、记忆与符号
├── templates/
│   └── index.html       单页骨架：画布、HUD、弹层、开场/暂停/通关界面
├── static/
│   ├── app.js           场景搭建、第一人称移动、交互派发、弹层渲染
│   ├── style.css        liminal 风格界面
│   └── vendor/three.min.js
└── data/                运行时存档（gitignore）
```

### 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/healthz` | 探活，返回纯文本 `ok`，不读存档 |
| GET | `/` | 单页应用 |
| POST | `/api/session` | 新建一局（可带 `seed`），返回房间、通道、线索与初始状态 |
| GET | `/api/session/latest` | 继续上次未通关的一局 |
| GET | `/api/state?runId=` | 单独取进度快照 |
| POST | `/api/action` | 所有操作：`pickup_receiver` / `read` / `scan` / `report` / `classify` / `align` / `pool` / `finish` |

`/api/action` 返回 `result`：`accepted`、`incorrect`、`missing_evidence`、`already_complete`、`locked`、`needs_receiver`，前端据此提示。

### 规则实现（与 Unity 版一致）

- 10 房间网格 + 4 种朝向，`RoomGraph` 的可解性检查在 `solvable()` 里用 BFS 复现
- 两对主线索各有一处被改动，`altered[]` 保证每个配对里恰好一处不同
- 报告：`HasEvidence(12 << beat*2)` 才允许，报告未改动的那间判 `incorrect`
- 展品：两段记忆都归档后才能判定，两件都判定后才给第三块碎片
- 对齐：正确符号 = `((seed % 3) + 已对齐数) % 3`
- 泳池：`pool_stage` 必须 1→2 顺序推进，且要求 `calibrated == 7` 才亮出口

## 运行

```bash
python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt

flask --app app run --port 5070 --host 0.0.0.0   # 本地调试
gunicorn app:app                                 # 线上
```

> 端口避开 5060/5061（被浏览器列为不安全端口，Chrome 会直接 `ERR_UNSAFE_PORT`）。

## 自检与验证结果

| 项目 | 结果 |
| --- | --- |
| `python check.py`（deploy-kit-v1） | **12 / 12 通过** |
| 接口回归（完整通关 + 异常输入 + 种子复现） | **48 / 48 通过** |
| 浏览器冒烟（Edge headless + SwiftShader） | 页面错误 0；拾取 → 读档案 → 取样 → 报告全链路可用；报告通过后门闸从 8 扇变为 4 扇可见 |

## 与原 Unity 版的差异

| 项 | Unity 版 | 网页版 |
| --- | --- | --- |
| 引擎 | Unity 6000.7.1f1（URP） | Three.js + 原生 JS |
| 美术 | 自定义 shader、后期 Bloom/颗粒、程序化材质 | 程序化几何 + 噪点贴图 + 点光源，无后期处理 |
| 流程 | 完整第一人称移动、折返通道、Tab 引导 | 第一人称移动 + 门闸，引导以 HUD 任务提示与终端交互代替 |
| 展品换位（Shift） | 房间空置后随机换一件展品 | 未实现，展品固定 |
| 存档 | Unity persistent data path | 服务端 `DATA_DIR/runs.json` |

## 已知限制

- 仅桌面浏览器可用（需要指针锁定与 WebGL），移动端只保证界面不溢出
- 没有音效与语音：Unity 版的接收器音调提示改为文本（`LOW / MID / HIGH` + 音条）
- 展品换位、折返通道（FoldedPassages）、通关结算动画等非核心机制未移植
