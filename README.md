# NeuTTS 朗读（Obsidian 插件）

用 [neuttsjs](https://github.com/querycatai/neuttsjs)（NeuTTS Mini 1 的 Node-API 原生绑定）在 Obsidian 里离线朗读当前笔记。语音合成完全在本机完成，文本和音频不会离开设备。

> **仅支持 Obsidian 桌面端**（Windows / macOS / Linux）。neuttsjs 是原生 `.node` 组件，无法在移动端加载。

## 功能

- **本地离线朗读**：原生 addon、音色和文本前端数据随插件打包；模型权重放在插件目录的 `models/` 中，运行时不会联网。
- **9 种语言**：中文（默认）、English、日本語（需额外下载日语词典）、한국어、Français、Deutsch、Español、Português、Italiano。
- **22 个内置音色**：按语言分组，中文有 `mei`（女声）、`wei`（男声）、`hao`（男声）；播放器和设置页只列出当前语言可用的音色。
- **流式合成，边播边缓存**：不会等整篇文章合成完。第一句合成好就开始播放，播放时后台继续合成后面的句子，前方保持约 20–40 秒的音频缓存。
- **从光标处开始**：把光标放在想听的位置，执行“朗读当前笔记”即可从该段落开始；播放中再次执行会丢弃旧队列，从新的光标位置重新合成（相当于按光标跳转）。
- **播放器内跳转**：拖动或点击进度条可跳到任意句子，同样会丢弃旧队列并从目标句重新合成。
- **完整播放控制**：暂停、继续、停止、再读一遍；播完自动进入完成状态。
- **语速（不变调）**：0.6–1.6 倍速。每句音频调度前先做 WSOLA 时间拉伸，再按 1.0× 播放，所以变速只改变节奏、不改变音高；不提供独立音高调节。
- **Markdown 清洗**：跳过 YAML frontmatter、代码块、行内代码、块级公式、HTML 注释、Obsidian 注释、链接地址、图片/嵌入、标签；保留正文、标题、列表、任务、引用、Callout、表格内容；`[[双链|别名]]` 读别名。
- **记忆默认设置**：朗读语言、音色、语速、是否从光标开始都会保存到插件数据里。
- **切换笔记自动停止**，不会把上一篇的音频串到新笔记里。
- **已播放音频及时释放**：每句播放结束后立即断开节点、清空 AudioBuffer 引用并移出队列。

## 安装

### 1. 准备模型（必须）

模型权重不随插件或仓库分发：它们在 Hugging Face 上受限，并适用 **NeuTTS Open License v1.1**。

1. 登录 Hugging Face，打开 <https://huggingface.co/neuphonic/neutts-mini-1> 并同意许可条款；
2. 在 <https://huggingface.co/settings/tokens> 创建一个有读取权限的 token；
3. 在仓库目录运行：

```bash
# PowerShell
$env:HF_TOKEN = "hf_xxx"
npm run fetch-models -- --accept-license

# 需要代理时：把 PROXY_HOST:PROXY_PORT 换成你的代理 IP 和端口
# 也可以不写 --proxy，直接设置 HTTPS_PROXY / HTTP_PROXY 环境变量
npm run fetch-models -- --accept-license --proxy http://PROXY_HOST:PROXY_PORT

# 可选：日语词典（约 107 MB）
npm run fetch-models -- --accept-license --japanese

# 校验已下载的文件（大小 + SHA-256）
npm run fetch-models -- --verify-only
```

默认只下载 CPU 推理需要的两个文件（约 78.5 MB，不需要音色克隆用的 encoder）：

- `neutts-backbone-q8_0.gguf`（54,083,840 字节）
- `neutts-decoder-q8_0.gguf`（24,452,704 字节）

文件会保存到仓库的 `models/` 目录。也可以直接下载到 `<vault>/.obsidian/plugins/neutts-tts-reader/models/`，或在插件设置里把“模型目录（高级）”指向任意文件夹。

### 2. 从源码构建并安装（推荐）

要求：Node.js 20+（开发时使用 Node 26）。

```bash
git clone git@github.com:chucongqing/obsidian-neutts-tts.git
cd obsidian-neutts-tts
npm install
npm run fetch-assets     # 校验/补齐当前平台的 neuttsjs 原生 addon（npm install 通常已下载）
npm run build
npm run install:my-notes -- "D:\path\to\your-vault"
```

`install:my-notes` 默认安装到本仓库旁边的 `../my-notes`，也可以像上面那样传入任意 vault 路径。脚本会：

1. 把 `build/` 原地更新到 `<vault>/.obsidian/plugins/neutts-tts-reader/`，**保留已有的 `models/` 和 `data.json`**；文件按内容比较、只覆盖有变化的文件，因此 Obsidian 正在运行时也能执行（被占用的相同原生 addon 会保留；如果 addon 版本变化，脚本会提示重启 Obsidian 后再运行一次）；
2. 如果仓库的 `models/` 里有 `.gguf` 模型（或 `japanese/` 词典）而目标插件目录没有，则复制过去（不覆盖已有文件）；
3. 把 `neutts-tts-reader` 追加到 `<vault>/.obsidian/community-plugins.json`（不会改动其他插件）；
4. 不改动你的笔记。

如果 Obsidian 已经打开，安装后请重启 Obsidian，或在 **设置 → 第三方插件** 里确认 **NeuTTS 朗读** 已启用。

### 3. 手动复制

把 `build/` 目录复制为：

```text
<你的 vault>/.obsidian/plugins/neutts-tts-reader/
├── main.js
├── manifest.json
├── styles.css
├── LICENSE
├── THIRD_PARTY_NOTICES.md
├── models/                     # 模型文件（不随 build 生成，需要单独放）
│   ├── neutts-backbone-q8_0.gguf
│   └── neutts-decoder-q8_0.gguf
└── vendor/neuttsjs/
    ├── index.js
    ├── package.json
    ├── addon/neuttsjs.node
    ├── lib/  data/  voices/  licenses/
    └── ...
```

然后在 Obsidian 的“第三方插件”中启用 **NeuTTS 朗读**。首次使用前需要关闭“安全模式 / 受限模式”。

## 使用

### 命令面板

| 命令 | 说明 |
| --- | --- |
| `朗读当前笔记` | 默认从光标所在段落开始；设置里关闭“从光标开始”或在阅读视图下则从头开始。播放中执行会跳到当前光标处重新开始。 |
| `从头朗读当前笔记` | 忽略光标，从第一个可读段落开始。 |
| `暂停 / 继续朗读` | 暂停或继续当前朗读。 |
| `停止朗读` | 立即停止并关闭播放器。 |
| `检查朗读引擎与模型状态` | 只加载原生 addon（不需要模型），弹窗报告 neuttsjs / runtime 版本、内置音色数量，以及模型目录是否缺少文件。下载模型前可先用它确认 Obsidian 能加载原生组件。 |

左侧 Ribbon 的声音图标等同于“朗读当前笔记”。

### 播放器

播放时右下角会出现迷你播放器：

- 顶部显示状态（正在加载 / 正在准备 / 正在朗读 / 已暂停 / 朗读完成 / 朗读出错）。
- 中间显示当前正在读的句子（最多三行，过长会截断）；出错时显示原因（例如缺少模型文件）。
- 进度条显示整篇进度，右侧同时显示当前缓存了多少秒音频；拖动或点击进度条可跳转到指定句子。
- **暂停 / 继续 / 再读一遍 / 重试** 按钮，以及 **停止** 按钮。
- 底部可选 **语言**、**音色**（随语言变化）、**语速**。播放中修改任意一项会从当前句开始，用新设置重新合成；切换语言时如果当前音色不属于该语言，会自动换成该语言的默认音色。

### 设置页

在 **设置 → 第三方插件 → NeuTTS 朗读** 中可设置：

- 默认朗读语言（默认中文）
- 默认音色（只列出当前默认语言的音色）
- 默认语速（0.6–1.6，变速不变调）
- 是否从光标所在段落开始
- 模型目录（高级，留空使用插件目录下的 `models/`）与模型文件检查结果

## 流式合成与内存策略

```text
当前笔记 → Markdown 清洗/分块 → planner 切句（≤24 秒/句）
        → NeuttsEngine（createRequire 加载 vendor/neuttsjs 原生 addon）
        → 逐句 NeuTTSMini.synthesize() → 补句间停顿 → 按语速做 WSOLA 时间拉伸（不变调）→ Web Audio 调度队列 → 播放
```

- 文章先由前端按句切分（`src/planner.ts`，纯函数），不生成全部音频。
- 主线程每次最多只向引擎请求 **一句** 合成；addon 的合成在原生工作线程上执行，不阻塞 Obsidian 界面。
- 用“已调度但尚未播放的音频时长”控制预取：
  - 低于 20 秒时继续请求下一句；
  - 20–30 秒之间，只有估算下一句（按语速和句后停顿换算）后仍不超过 40 秒才请求；
  - 达到 30 秒后暂停请求，等播放消耗后再补。
- 第一句音频到达后立即开始播放，不等整段或整篇。
- 每句播放结束后从调度队列移除，断开节点并清空 AudioBuffer 引用；被停止或跳转丢弃的队列也一样。
- 跳转、修改语言/音色/语速、切换笔记、停止时：旧作业立即作废（`AbortController` 触发 neuttsjs 取消），已调度节点立刻停止，之后的结果因 `jobId` 不匹配被丢弃。
- 引擎输出为 24 kHz 单声道 Float32；每句末尾按标点补 0.5 秒（段落 0.75 秒、分句 0.25 秒）静音，再交给播放器。
- 语速为 1.0× 时音频原样入队；其他语速在调度前用 `src/time-stretch.ts` 的 WSOLA（30 ms 帧、15 ms 重叠、±8 ms 相似度对齐搜索）离线拉伸到 `原长 / 语速`，播放时 `playbackRate` 恒为 1.0，因此音高保持不变。官方 neutts 运行时没有语速/音高参数，这是在播放侧做的时间拉伸。

## 支持范围与已知限制

- **仅支持桌面端**：插件依赖 Node-API 原生 addon，`manifest.json` 已标记 `isDesktopOnly: true`，移动端不可用。
- **需要自备模型**：模型权重受 Hugging Face 门控和 NeuTTS Open License v1.1 约束，不随仓库分发；没有模型时插件会显示缺少文件的提示。
- **语速是后处理时间拉伸**：neuttsjs / 官方 neutts 运行时没有原生语速或音高参数，语速由插件用 WSOLA 时间拉伸实现，变速不变调；接近 0.6× / 1.6× 时可能有轻微的时间拉伸痕迹，没有独立音高调节。
- **不做音色克隆**：只使用 22 个内置音色；不下载也不使用 `neutts-voice-encoder-q8_0.gguf`。
- **单次合成上限 30 秒**：planner 按估算时长把长句拆到 24 秒以内；极端情况下如果仍触发 30 秒截断，该句可能不完整（控制台会有警告）。
- **日语需要额外词典**：`japanese/sys.dic` 约 103 MB，需要 `npm run fetch-models -- --accept-license --japanese`；否则选择日语朗读会提示缺少词典。
- **只读取当前打开的 Markdown 笔记**；PDF、网页、Canvas 等不支持。
- 播放器显示当前句，但不会在编辑器正文里逐字/逐句高亮。
- Markdown 清洗是规则实现，不解析复杂插件语法（Dataview 查询、Excalidraw、自定义代码块等可能被跳过或留下少量文本）。
- 首次打开某个音色时 neuttsjs 会按需加载对应的 `.mtv` 音色；第一次合成还包含模型初始化，耗时会比后续句子长。

## 开发

```bash
npm install
npm run fetch-assets    # 可选：校验/补齐当前平台的 neuttsjs addon（带固定 SHA-256）
npm run fetch-models -- --accept-license   # 下载模型到 ./models（需要 HF_TOKEN）
npm run typecheck       # TypeScript 类型检查
npm test                # Vitest 单元测试（Markdown 清洗、切句/停顿、缓存策略、设置校验等）
npm run build           # 输出到 build/
npm run check           # typecheck + test + build
npm run smoke           # 不启动 Obsidian，直接用 Node 加载 addon + 模型合成一句并输出 smoke.wav
npm run install:my-notes -- "<vault path>"
```

`npm run smoke -- --models "<模型目录>" --text "测试文本" --voice mei --out smoke.wav` 可用于在安装进 Obsidian 前验证 addon 与模型是否可用；`--vendor` 可指向已安装插件里的 `vendor/neuttsjs`。

源码结构：

```text
src/
  main.ts             Obsidian 插件入口、命令、光标/笔记读取
  controller.ts       朗读会话状态机、流式预取、队列调度、暂停/跳转/释放
  engine.ts           NeuttsEngine：加载 vendor/neuttsjs，管理模型、切句计划、合成与取消
  planner.ts          文本切句、长句拆分、句后停顿与时长估算（纯函数）
  buffer-policy.ts    20–40 秒缓存窗口的纯函数策略
  protocol.ts         引擎与控制器之间的类型/接口
  neutts-types.ts     neuttsjs 运行时 API 的最小类型声明
  markdown.ts         Markdown/Obsidian 语法清洗与光标位置映射
  audio-utils.ts      尾部停顿补齐
  time-stretch.ts     WSOLA 时间拉伸（变速不变调，纯函数）
  ui.ts               迷你播放器 DOM 视图
  settings.ts         设置页（含模型状态检查）
  constants.ts        语言、音色、范围、默认设置、选项一致性处理
scripts/
  fetch-assets.mjs    下载/校验 neuttsjs 原生 addon
  fetch-models.mjs    从 Hugging Face 下载并校验模型（支持代理）
  install.mjs         安装到 vault（保留 models 与 data.json）
  smoke.mjs           独立合成冒烟测试
tests/                Vitest 单元测试
```

本仓库不包含 `node_modules/`、`build/` 和 `models/`，它们由 `.gitignore` 排除。

## 第三方组件与许可

- 本插件代码采用 MIT 许可，见 [LICENSE](LICENSE)。
- [neuttsjs](https://github.com/querycatai/neuttsjs) 1.0.0：
  - JavaScript 封装与绑定层源码：MIT；
  - 原生 addon 内嵌的 `libneutts` 2.0.1 运行时、内置音色（FLEURS / Common Voice 片段）与文本前端数据：**NeuTTS Open License v1.1**；
  - 完整条款与第三方声明随插件分发在 `vendor/neuttsjs/licenses/` 与 `vendor/neuttsjs/THIRD_PARTY_NOTICES.md`。
- **NeuTTS Open License v1.1 要点**（非法律意见）：
  - 运行时、衍生作品及**生成的音频输出**的商用范围限于年收入不超过 **100 万美元**的法律主体；超过需另行获得 Neuphonic 授权；
  - 未实现 Perth 音频水印（`watermarked` 恒为 `false`）；
  - 模型权重来自 `neuphonic/neutts-mini-1`，由用户自行在 Hugging Face 同意许可后下载，本仓库不包含权重。
- 更完整的来源、校验值与修改说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 常见问题

- **还没下载模型，怎么确认插件能加载原生组件？** 安装并重启 Obsidian 后，执行命令“检查朗读引擎与模型状态”。如果提示“neuttsjs 1.0.0（runtime 2.0.1）加载成功，22 个内置音色”，说明原生 addon 在 Obsidian 中工作正常，只剩模型文件；如果提示“无法加载 neuttsjs 原生组件”，请把该提示和开发者控制台里的错误一起反馈。
- **启用后点朗读提示缺少模型？** 插件需要 `neutts-backbone-q8_0.gguf` 和 `neutts-decoder-q8_0.gguf`。先运行 `npm run fetch-models -- --accept-license`，再运行安装脚本，或在设置页把模型目录指向已下载的文件夹；设置页会显示当前模型目录和缺失文件。
- **模型下载报 HTTP 401/403？** 需要先在 Hugging Face 模型页面同意 NeuTTS 许可，并确认 `HF_TOKEN` 有效；被限流或需要代理时加 `--proxy http://<代理IP>:<端口>`（或设置 `HTTPS_PROXY` / `HTTP_PROXY` 环境变量）。
- **启用后没看到播放器？** 播放器只在有朗读任务时出现；先打开一篇 Markdown 笔记，点击左侧声音图标或执行“朗读当前笔记”。
- **第一次点朗读要等几秒？** 需要初始化原生模型并合成第一句，属正常现象；之后切句合成会快很多。
- **没有声音？** 检查系统输出设备和 Obsidian 音量；暂停状态下按钮会显示“继续”。
- **英文笔记能读吗？** 可以，在播放器或设置里把语言切到 English；其他内置语言同理（日语需词典）。
- **想恢复默认设置？** 在设置页改回默认值，或删除 `<vault>/.obsidian/plugins/neutts-tts-reader/data.json` 后重载插件。
