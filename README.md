# 积木 3D 搭建助手 · M4

积木 3D 搭建助手是说明书工作台。可导入最多 5,000 件的逐件 JSON、LDraw LDR 和 MPD 模型，项目与版本保存在 IndexedDB。工作台支持分包与子组件筛选、空间排步、3D 框选调步和料号目录交换。可导出同版本的 A4 PDF 与 BOM CSV，也可启用 FastAPI 项目同步，由设计、复搭审核和发布账号协作。导航中的「照片创意与样例」提供本机照片生成，以及小屋、小鸭、机器人三个离线样例。

## 快速启动

从 ZIP 解压或首次配置电脑时，参阅 [Windows 环境搭建与启动](docs/环境搭建与启动.md)。

建议使用 Node.js 22.13+ 和 Python 3.10+。以下命令适用于 Windows PowerShell，在项目根目录执行。

### 启动说明书工作台或体验 3D 样例

```powershell
npm.cmd ci
npm.cmd run dev
```

打开本机工作台，点击「打开演示项目」载入原创的「迷你展台」，或用「导入模型 JSON / LDraw」加载自己的模型。 [本机工作台](http://127.0.0.1:5173/) · [企业试点指南](docs/pilot/企业试点指南.md)

首次导入包含特殊件的 `.ldr` / `.mpd` 前，可运行 `python scripts/setup-ldraw-library.py` 安装本机零件库。已有官方 `complete.zip` 时，直接把文件路径作为参数传给脚本。Vite 与静态部署从同源按需读取 ZIP 片段，静态服务器需支持 HTTP Range。导入后，项目及其备份会保存已经解析的几何。此前保存为占位件的模型可用原始 `.ldr` / `.mpd` 重新导入。零件数据来源见 [LDraw 官方零件库](https://library.ldraw.org/)。

### 预览与导出说明书

1. 在「步骤」选中要调整的步骤。打开「版面」，选择主图视角、局部俯视图显示方式，添加操作提示或勾选独占一页，点击「保存本步版面」。
2. 在「版本与复搭」打开「A4 预览」，翻页检查取件、落位、页码和换面提示。勾选「灰度预览」可模拟黑白阅读。预览读取已保存的内容。
3. 导出「试拼稿 PDF」与「BOM CSV」，核对同一版本号。现行模板的标题、步骤号、操作提示和料号可在 PDF 阅读器中搜索。导出在浏览器内按页处理，大套装可通过页数进度查看生成情况。步骤、料号或版面在导出后发生变更，会产生新版本并重新走复搭审核。
4. 第二版存档可继续预览和导出原模板。在当前旧版的「版面」选择「生成第三版草稿」，即可在保留旧版本及原审核记录的情况下升级。

大套装分包、批量调步及三角色协同的验收结果和可导入样例见 [M4 验收记录](docs/pilot/M4验收记录.md)。

### 保存项目历史节点

在当前项目的「项目历史」填写名称并点击「保存历史节点」。节点随当前站点的浏览器存档保存模型、步骤、料号目录和版面设置。点击「恢复为新版本」会将节点复制成可编辑草稿，原版本可继续通过「查看版本」打开。恢复后的草稿需重新导出和复搭审核。

### 备份或迁移项目

1. 点击「下载项目备份」，保存包含所有项目的 JSON 文件。版本和历史节点共享模型与料号目录快照，备份文件自带还原这些引用所需的数据。
2. 换浏览器、换电脑，或从开发地址切到 FastAPI 单端口地址时，点击「导入项目备份」迁移。导入会合并项目，完全相同的项目自动去重。同一项目编号的内容有冲突时，整次导入会中止。需要查看冲突副本时，可在另一个浏览器配置中打开。
3. 首次打开工作台会自动从同源浏览器的 `localStorage` 迁移旧存档。旧存档损坏时，可先用「下载原始存档」保留原始内容，再导入有效备份。项目备份同时支持 v1 和 v2，导入上限为 64 MiB。

照片创意的生成历史单独保存在本机 SQLite，备份文件只包含说明书工作台项目。已下载的 PDF 和 CSV 可与项目备份一起归档。

### 体验照片创意与离线样例

切换「照片创意与样例」即可查看小屋成品。点「播放」会从底板开始，左侧可切换样例，视口支持拖动旋转、滚轮或双指缩放、点击零件。时间轴支持方向键、Home 和 End。

### 启用照片生成

1. 安装并启动 Ollama，然后下载本机视觉模型。Windows 的 Ollama 桌面应用运行时通常已监听默认端口。若 API 尚未启动，在一个终端执行 `ollama serve`。

   ```powershell
   ollama pull qwen3-vl:2b-instruct
   ```

   [Ollama 本机视觉用法](https://docs.ollama.com/capabilities/vision) · [默认模型](https://ollama.com/library/qwen3-vl:2b-instruct)

2. 在另一终端安装并启动后端，保留前端终端运行。首次配置时把示例环境变量复制为 `.env`。

   ```powershell
   python -m venv .venv
   .\.venv\Scripts\python.exe -m pip install -r requirements.txt
   Copy-Item .env.example .env
   .\.venv\Scripts\python.exe -m uvicorn workshop.main:app --host 127.0.0.1 --port 8000 --env-file .env
   ```

   如果 Windows 保留了 8000 或该端口已被占用，可将后端的 `--port` 改为可用端口（例如 `8010`），并在前端终端设置 `$env:BRICK_API_PORT = '8010'` 后重新运行 `npm.cmd run dev`。工作台仍从 5173 打开。

3. 打开「照片创意与样例」，选择或拖入一张 JPEG / PNG。默认用「自动判断」，正对拍摄的竖直作品也可选「竖直轮廓」。点击「生成搭建步骤」。成功后可从底板播放，右侧显示用料，记录可在「生成历史」重新打开。

### 查看生成历史

「照片创意与样例」的「生成历史」按最近生成顺序列出草案。点击名称可恢复 3D 模型、搭建步骤和用料清单，无需重新生成。使用记录旁的删除按钮可删除该条历史。

历史由 FastAPI 保存在本地 SQLite 的 `.local-data/photo-history.sqlite3`，重启服务或刷新页面后仍可读取。数据库记录模型、步骤、用料和生成时间，原图只在生成时处理。历史接口为 `GET /api/history`、`GET /api/history/{id}` 和 `DELETE /api/history/{id}`。

### 本机 API 配置

| 变量 | 默认值或填写方式 |
| --- | --- |
| `LOCAL_API_PROVIDER` | `ollama`，兼容模式填写 `openai` |
| `LOCAL_API_URL` | Ollama 使用 `http://127.0.0.1:11434`，OpenAI 兼容服务可使用 `http://127.0.0.1:1234/v1` |
| `LOCAL_VISION_MODEL` | Ollama 使用 `qwen3-vl:2b-instruct`，兼容模式填写服务实际加载的视觉模型 ID |
| `LOCAL_API_TIMEOUT_SECONDS` | `180`，冷启动较慢时可调大 |
| `LOCAL_API_KEY` | 默认留空，仅在本机 API 启用鉴权时设置 |
| `PHOTO_HISTORY_DB` | 可选，本地 SQLite 文件路径。默认使用项目目录下的 `.local-data/photo-history.sqlite3` |

兼容模式可连接已加载视觉模型的 LM Studio。浏览器只向工作台的 `POST /api/generate` 提交 `image` 字段，后端只向配置的回环地址请求推理。应用在内存中处理照片，应用日志记录生成耗时、状态和错误类别。上传上限 8 MiB，图片在处理 EXIF 后按长边最大 1024 像素缩放。 [LM Studio Chat Completions](https://lmstudio.ai/docs/developer/openai-compat)

### 本机构建

```powershell
npm.cmd run build
.\.venv\Scripts\python.exe -m uvicorn workshop.main:app --host 127.0.0.1 --port 8000 --env-file .env
```

构建后重新启动 FastAPI，即可从 [单端口工作台](http://127.0.0.1:8000/) 同时访问页面和 API。体验样例时可直接用 `npm.cmd run preview` 访问 [构建预览](http://127.0.0.1:4173/)。

### 启用项目同步

1. 执行 `npm.cmd run build`。运行 FastAPI 的机器需要在 PATH 中保留 Node.js，以运行与浏览器共用的版本和发布校验。
2. 在 `.env` 配置 `BRICK_PROJECT_ACCESS`。首次配置可从 `.env.example` 复制。每个账号填写显示名、访问密钥、角色和授权项目。角色为 `design`、`review` 或 `publish`。`projects` 填项目 ID 数组，试点管理员可用 `["*"]` 授权全部项目。每个账号分别生成一个密钥。

   ```powershell
   .\.venv\Scripts\python.exe -c "import secrets; print(secrets.token_urlsafe(32))"
   ```

   ```ini
   BRICK_PROJECT_ACCESS='[{"name":"设计员","token":"替换为生成的设计密钥","role":"design","projects":["*"]},{"name":"复搭员","token":"替换为生成的复搭密钥","role":"review","projects":["*"]},{"name":"发布员","token":"替换为生成的发布密钥","role":"publish","projects":["*"]}]'
   ```

3. 本机使用上一节的单端口启动命令。两台设备访问同一个内网服务时，在服务机器上使用适用于内网域名的可信证书，然后把同一 HTTPS 地址交给两个设备。

   ```powershell
   .\.venv\Scripts\python.exe -m uvicorn workshop.main:app --host 0.0.0.0 --port 8443 --env-file .env --ssl-certfile D:\certs\workbench.pem --ssl-keyfile D:\certs\workbench-key.pem
   ```

4. 设计员在「项目同步」连接并点击「将当前项目加入同步」。已有离线试拼稿、复搭或发布状态的当前版本会保留为历史，同时建立新的共享草稿。编辑后点击「上传草稿改动」，再在「版本与复搭」分别保存共享试拼稿 PDF 和 BOM。复搭员打开同一共享项目，下载对应文件并登记结果。发布员刷新后确认状态并正式发布，随后可以从发布快照导出同版号 PDF 和 BOM。

共享数据库默认为 `.local-data/projects.sqlite3`，可用 `BRICK_PROJECT_DB` 设置服务器本地路径。照片历史仍使用独立数据库。服务端保存共享版本和不可变试拼文件，IndexedDB 保存本地项目、已读取的共享项目与待上传草稿。同步采用手动上传与刷新。断网可继续保存设计改动，冲突时可用「保留本地副本并刷新」。访问密钥仅在当前网页会话中使用，刷新页面后需要重新连接。

## 测试与项目结构

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
npx.cmd tsc --noEmit
npm.cmd run lint
npm.cmd run test:unit
npm.cmd run build
.\.venv\Scripts\python.exe -m ruff check workshop tests/test_workshop.py tests/test_projects.py tests/browser/pdf_inspect.py
.\.venv\Scripts\python.exe -m mypy
.\.venv\Scripts\python.exe -m pytest -q
npx.cmd playwright install chromium
$env:BRICK_TEST_PYTHON = (Resolve-Path .\.venv\Scripts\python.exe).Path
npm.cmd run test:e2e
```

Windows 上已有 Microsoft Edge 时，可设置 `$env:BRICK_BROWSER_CHANNEL = 'msedge'` 并直接运行浏览器测试。

- `docs/pilot/` 包含试点指南、模型模板及 M4 展陈拼板样例。
- `tests/` 包含前端单元与浏览器测试、后端测试和测试夹具。
- `workshop/bricks.py` 校验网格、排砖、检查支撑并生成步骤与用料。
- `workshop/vision.py` 处理图片和 Ollama / OpenAI 兼容协议。
- `workshop/photo_outline.py` 从主体清晰、背景容易分离的照片提取轮廓，供竖直草案或平铺草案使用。
- `workshop/history.py` 保存生成结果，提供历史记录查询和删除。
- `workshop/projects.py` 提供共享项目、版本附件、复搭及发布 API。
- `src/` 包含 React 工作台、Three.js 播放器和打包的样例。修改样例草图后，运行 `.\.venv\Scripts\python.exe -m workshop.sample_models` 重生成 `src/samples.json`。
- `src/pilot/` 包含逐件模型、目录匹配、版本审核、说明书分页和文件导出。浏览器支持离线工作，FastAPI 保存共享项目并校验发布流程。

## 照片创意草案的边界

照片生成的是创意草案。视觉模型的柱状网格最多为 8×8 底板、六层。竖直轮廓从照片可见一面估算，最多十层、两颗凸点深，可使用 2×4 砖表达有支撑的伸出部位。砖型、数量、深度和隐藏连接均需按原搭法逐件核对。程序检查网格占位与支撑，实体稳定性以实际复搭为准。

「自动判断」优先使用视觉模型的有效网格。模型返回全空网格时，会尝试用清晰的竖直轮廓继续生成。难以判断方向时，可手动选择「竖直轮廓」，也可在出现提示后主动选择「生成单层轮廓草案」。背景复杂、主体被裁切或无法分离时，页面会提示换图。API 可传 `upright=true` 选择竖直轮廓，或传 `allow_flat=true` 选择单层平铺。

自动化测试覆盖排砖、覆盖与支撑、离线样例一致性、两种模拟模型协议、照片错误、历史恢复与删除，以及桌面和窄屏交互。真实视觉模型验收需另用 10 张独立成品照，覆盖至少 4 种题材，结构通过目标为 8 张，并逐张对照轮廓、比例及主色。

蓝白爱心的原搭法请使用逐件模型。原图的爱心竖直搭了六层，共 11 件。 [逐件模型](outputs/real-manual-test/lego-heart-model.json) · [料号目录](outputs/real-manual-test/lego-heart-catalog.json) · [原教程](https://www.steamsational.com/lego-heart/)
