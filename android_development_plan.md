# 「蜀韵茶馆」安卓端（Capacitor / Android WebView）开发计划

> 本文档基于项目当前代码结构与实测环境制定，目标是在**保持云服务器零依赖 Node.js 后端稳定运行、且不破坏现有 Web 端**的前提下，采用 **Capacitor + Android WebView** 方案打包独立安卓 APK，并与网页端同服互通（账号、筹码、房间码进房、大厅列表进房、实时对局全部共用）。

---

## 1. 目标与核心架构选型

### 1.1 为什么选择「本地静态资源内嵌 + 云端通信」模式

对当前前端目录 [public/](file:///d:/majiang/public) 统计结果如下：共 **46 个文件**，总体积仅 **891.9 KB**（其中 [assets/](file:///d:/majiang/public/assets) 含 27 张 SVG 牌面与 8 个 `.ogg/.wav` 音效共 705 KB，[js/](file:///d:/majiang/public/js) 共 113.2 KB，[css/](file:///d:/majiang/public/css) 共 39.6 KB）。

| 对比维度 | 推荐：本地静态资源内嵌（`webDir`） | 备选：远程 URL 套壳（`server.url`） |
| --- | --- | --- |
| **首屏速度 & 弱网表现** | 静态资源随 APK 安装在本地，秒开且弱网下可展示自定义重连页 | 弱网或服务重启时容易白屏或弹出系统 WebView 错误页 |
| **原生桥接稳定性** | Capacitor 运行于本地 `https://localhost` 安全上下文，原生插件（TTS、横屏锁定、震动、返回键）最稳定 | Capacitor 官方不建议在生产环境开启远程 `server.url` 注入桥接 |
| **静态资源路径兼容** | `/assets/tiles/*.svg`、`/assets/sounds/*` 相对路径无需修改即可直接命中本地包 | 全部每次从服务器拉取，消耗流量 |
| **安装包增量** | 仅增加不到 1 MB | 几乎相同（底层仍包含 Capacitor + Android 壳） |

因此正式发包采用 **「Capacitor 本地资源内嵌（`webDir: "www"`）+ 连接云服务器 REST API / WebSocket」**，开发调试阶段可按需使用远程调试或 `adb reverse`。

### 1.2 架构与目录隔离原则

为保证云端服务端继续保持「零外部 npm 依赖、直接 `npm start` 启动」（[package.json](file:///d:/majiang/package.json)），**不在根目录安装 Capacitor 依赖**，而是在仓库内新建独立的 `mobile/` 子目录管理安卓工程与构建脚本：

```mermaid
flowchart LR
  Public["public/ (Web 共享前端)"] -->|"sync-web.mjs (裁剪 admin 并注入服务器地址)"| MobileWww["mobile/www/ (APK 内嵌静态资源)"]
  MobileWww -->|"npx cap sync android"| AndroidProj["mobile/android/ (Android Studio / Gradle 工程)"]
  AndroidProj -->|"Capacitor WebView + 原生插件"| Apk["蜀韵茶馆 Android APK"]
  Apk -->|"HTTPS REST API + WSS WebSocket"| CloudServer["云服务器 Node.js (src/server.js + SQLite)"]
  Browser["PC / 手机 Web 浏览器"] -->|"同源 HTTP + WS"| CloudServer
```

---

## 2. Phase 0：开发环境与云端前置条件

### 2.1 本机环境现状核查

在当前开发机实测工具链结果如下：

| 检查项 | 当前状态 | 说明 |
| --- | --- | --- |
| **Node.js** | `v24.15.0` ✅ | 满足 Capacitor 7 CLI 要求 |
| **npm** | `12.0.2` ✅ | 可直接管理 `mobile/` 独立依赖 |
| **Java (JDK)** | `21.0.6 LTS` ✅ | 满足 Android Gradle Plugin 8.7+ 要求 |
| **Android SDK / `adb`** | 未安装 ❌ | `ANDROID_HOME`、`ANDROID_SDK_ROOT` 为空，`%LOCALAPPDATA%\Android\Sdk` 不存在 |

### 2.2 编译环境补齐（二选一）

- **方案 A（推荐，支持本机真机调试与出包）**：
  - 安装 Android Studio（或仅安装 Android Command-Line Tools），通过 SDK Manager 安装：
    - `Android SDK Platform 35`（Android 15，Capacitor 7 默认目标）
    - `Android SDK Build-Tools 35.0.0`
    - `Android SDK Platform-Tools`（含 `adb`）
  - 配置系统环境变量 `ANDROID_HOME`，并将 `%ANDROID_HOME%\platform-tools` 加入 `PATH`。
- **方案 B（免本地安装 SDK，云端自动出包）**：
  - 在仓库新增 `.github/workflows/android-build.yml`，利用 `ubuntu-latest` 预装的 Android SDK 自动运行同步脚本与 `./gradlew assembleDebug` / `assembleRelease`，直接下载产物 APK。

### 2.3 云端服务器网络要求（Android 9+ 安全策略）

- **正式环境（强烈建议）**：Android 9（API 28）以上默认禁止明文 `http://` 和 `ws://` 请求。建议为云服务器配置域名与 HTTPS + WSS（例如 Nginx / Caddy 反向代理）：
  - Nginx 必须透传 `/ws` 的 `Upgrade` 与 `Connection: upgrade` 请求头，并调大 `proxy_read_timeout`（如 `300s`，配合客户端 20 秒 `PING` 心跳避免断连）。
- **测试过渡期（仅公网 IP + HTTP 时）**：
  - 若云服务器暂未配 HTTPS 证书，需在 `mobile/android/app/src/main/res/xml/network_security_config.xml` 中**仅针对云服务器 IP 白名单**开启 `cleartextTrafficPermitted="true"`（不要对全域名放行明文），并在 `capacitor.config.json` 中设置 `android.allowMixedContent: true`。

---

## 3. Phase 1：后端最小改造（预计 0.25 天）

现有后端鉴权（[auth.js](file:///d:/majiang/src/auth.js#L47-L75)）已经通过 `Authorization: Bearer <token>` 与 WebSocket `?token=<token>` 完成认证，完全不依赖浏览器 Cookie，因此**登录、建房、进房、牌局协议零改动**。只需补充跨域（CORS）支持，使 Capacitor 本地源 `https://localhost` 能正常调用云端 API：

1. **添加统一 CORS 中间件逻辑**（修改 [server.js](file:///d:/majiang/src/server.js#L82-L115) 与 [api.js](file:///d:/majiang/src/routes/api.js#L11-L19)）：
   - 读取环境变量 `CORS_ORIGINS`（默认值：`https://localhost,http://localhost,capacitor://localhost`）。
   - 对匹配允许列表的请求 `Origin`，在 `/api/*` 响应头附加：
     - `Access-Control-Allow-Origin: <origin>`
     - `Vary: Origin`
     - `Access-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, OPTIONS`
     - `Access-Control-Allow-Headers: Content-Type, Authorization`
   - 在路由分发前统一拦截 `OPTIONS` 预检请求并返回 `204 No Content`。
2. **补充自动化测试**（修改 [api.test.js](file:///d:/majiang/tests/api.test.js)）：
   - 验证 `Origin: https://localhost` 的 `OPTIONS /api/auth/guest` 预检返回 `204` 及正确响应头；
   - 验证跨域 `GET /api/public/config` 携带 `Access-Control-Allow-Origin`；
   - 验证未在白名单内的未知 `Origin` 不会获得放行头。

---

## 4. Phase 2：前端移动端适配与原生桥接抽象（预计 1–1.5 天）

所有前端改造均保留浏览器兼容性，确保 Web 端行为不变。

### 4.1 运行时地址配置与网络调用解耦

- **新增 [public/js/runtimeConfig.js](file:///d:/majiang/public/js/runtimeConfig.js)**：
  - 检测运行环境：`isNativeApp = Boolean(window.Capacitor?.isNativePlatform?.())`。
  - 读取构建时注入的 `window.__APP_CONFIG__?.serverOrigin`（Web 端为空字符串，App 端为云服务器地址如 `https://mj.example.com`）。
  - 导出统一 URL 构造器：`apiUrl(path)` 与 `wsUrl(path)`（`https://` 自动转为 `wss://`，`http://` 自动转为 `ws://`）。
- **改造接口与 WebSocket 连接**：
  - [gameApp.js](file:///d:/majiang/public/js/gameApp.js#L81-L93) 中的 `apiFetch(url, options)` 改用 `apiUrl(url)`（覆盖 `/api/public/config`、`/api/me`、`/api/auth/guest`、`/api/auth/register`、`/api/auth/login`、`/api/auth/logout`、`/api/history` 共 7 个接口）。
  - [wsClient.js](file:///d:/majiang/public/js/wsClient.js#L43-L47) 的 `connect()` 改用 `wsUrl('/ws')` 构造连接地址，不再写死 `window.location.host`。

### 4.2 App 端入口裁剪与移动端文案清理

- **隐藏后台管理入口**：[index.html](file:///d:/majiang/public/index.html#L21) 登录页顶栏、页脚（第 64 行）及大厅 `#lobby-admin-link`（第 80 行）添加 `.web-only` 类；当 `isNativeApp` 为真时在 `<body>` 挂载 `.is-native-app` 使其自动隐藏（后台管理仅留给 Web 端使用）。
- **移除桌面快捷键提示**：[gameApp.js](file:///d:/majiang/public/js/gameApp.js#L885-L945) 中的操作按钮（`胡`、`杠`、`碰`、`过`）与提示语（[gameApp.js](file:///d:/majiang/public/js/gameApp.js#L1095-L1110)）在移动端隐藏 `[H]`、`[G]`、`[P]`、`[Space]` 键盘后缀及「按 Space 过 / 双击打出」描述。

### 4.3 横屏与矮屏 / 全面屏布局专项改造（关键工作）

当前 [game.css](file:///d:/majiang/public/css/game.css#L549-L578) 在手牌窄屏下最小宽度为 `32px` 且 `.hand-row` 设置了 `flex-wrap: nowrap`（第 812 行），14 张手牌在手机竖屏必然横向溢出；而手机横屏的典型可视高度仅 `360px–430px`，低于当前最低断点 `max-height: 650px`。需进行如下重构：

1. **Viewport 与安全区适配**：
   - 修改 [index.html](file:///d:/majiang/public/index.html#L5) viewport meta：
     `width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover`
   - 在 [common.css](file:///d:/majiang/public/css/common.css) 与 [game.css](file:///d:/majiang/public/css/game.css) 中针对全面屏挖孔/手势条应用 `env(safe-area-inset-top/right/bottom/left)`，同时设置 `touch-action: manipulation` 禁用双击缩放与 `overscroll-behavior: none` 禁止下拉橡皮筋滚动。
2. **新增横屏矮屏媒体查询（`@media (orientation: landscape) and (max-height: 500px)`）**：
   - **顶部 HUD（`.table-hud`）**：压缩高度至 `34px–38px`，隐藏过长的规则详情 `#hud-rules`（玩家点击「规则」按钮弹窗查看）。
   - **牌桌网格（`.table-felt`）**：木框 `border-width` 降至 `2px–3px`；左右席宽度缩至 `92px–108px`；`.seat-plate` 紧凑化（小头像 + 姓名 + 实时分数 + 庄/缺标签）。
   - **牌河与罗盘（`.center-arena` / `.compass-box`）**：`.mj-tile.river-tile` 使用响应式尺寸（约 `20px × 27px`–`24px × 32px`），罗盘 `.compass-box` 压缩为 `102px × 76px`，保证上下左右四家出牌区在 360px 高屏幕下互不遮挡。
   - **手牌与副露（`.self-play-row` / `.mj-tile.hand-tile`）**：取消无序换行导致的高度膨胀，采用 `clamp(26px, 4.6vw, 44px)` 自适应宽度（高度按 `1:1.36` 比例），保证在 **640×360** 至 **960×430** 横屏下即使 14 张手牌 + 碰杠副露也能单行完整显示且易于指尖点按。
   - **登录与大厅横屏适配**：`.auth-wrap` 与 `.lobby-container` 在矮屏下允许内部平滑滚动或改双栏紧凑排布，避免点击输入框弹出软键盘后遮挡提交按钮。
3. **触控交互增强**：
   - 将手牌 `mouseenter`/`mouseleave` 悬停高亮包裹在 `@media (hover: hover)` 条件或仅桌面端绑定，避免手机点击后同牌高亮常驻。
   - 在保留「单击选中、再次点击打出」的基础上，为手牌新增 Pointer Events **上滑出牌**手势（垂直向上滑动超过约 `28px` 直接打出该牌，不可出定缺外花色时给出错误音效 + 震动提示）。

### 4.4 音效与语音播报改造（[sound.js](file:///d:/majiang/public/js/sound.js)）

- **牌桌打击音效**：保留现有的 Web Audio API 解码 `.wav`/`.ogg`（[assets/sounds/](file:///d:/majiang/public/assets/sounds)）与程序合成音效，并在安卓原生侧关闭自动播放限制（`setMediaPlaybackRequiresUserGesture(false)`）。
- **语音播报双通道适配器**：目前 [gameApp.js](file:///d:/majiang/public/js/gameApp.js#L479-L499) 通过 `SoundFX.speak()` 播报 **27 张牌名**及「碰、杠、暗杠、呼叫转移、胡了、自摸胡、抢杠胡」共 **34 种语音**。由于部分安卓机型系统 WebView 对 `window.speechSynthesis` 支持残缺或无声：
  - **Phase 2 标配**：在 `SoundFX.speak()` 内优先检测 Capacitor 原生插件 `@capacitor-community/text-to-speech`（调用 Android 原生 `android.speech.tts.TextToSpeech`，`locale: 'zh-CN'`）；不可用时再降级回 `window.speechSynthesis`。
  - **可选增强**：后续可直接录制/生成 34 条四川话语音 `.ogg` 放入 `public/assets/voice/`，彻底摆脱系统 TTS 引擎差异。

### 4.5 生命周期、重连、返回键与震动反馈

新建移动端桥接模块 **`public/js/nativeBridge.js`**（在 Web 环境下为空操作 no-op，零副作用）：

1. **前后台切换重连**（配合 [wsClient.js](file:///d:/majiang/public/js/wsClient.js)）：
   - 监听 `document.visibilitychange` 及 Capacitor `App.addListener('appStateChange')`；
   - 从后台回到前台时立即检测 `ws.readyState`，若已断开则重置重连计数并立刻重连（服务端 `AUTH_OK` 会自动同步恢复当前对局）。
2. **Android 返回键分级拦截**（`@capacitor/app` `backButton`）：
   - 优先级 1：若有弹窗打开（规则、战绩、建房、提前结束投票外确认框）→ 关闭最上层弹窗；
   - 优先级 2：若处于牌局聊天抽屉打开状态 → 收起抽屉；
   - 优先级 3：若在牌桌对局中（`#table-screen`）→ 提示「对局进行中，请使用右上角退房或提前结束」，防止手势左滑返回误退；
   - 优先级 4：若在等待房间（`#waiting-screen`）→ 弹出确认或触发离开房间；
   - 优先级 5：若在登录页或大厅 → 提示「再按一次退出蜀韵茶馆」，2 秒内再次按下调用 `App.exitApp()`。
3. **屏幕常亮与震动反馈**：
   - 进入 `#table-screen` 时调用 `KeepAwake.keepAwake()`，返回大厅或退出时调用 `KeepAwake.allowSleep()`；
   - 轮到自己出牌、可碰/杠/胡提示、误点锁定非缺牌时通过 `@capacitor/haptics` 触发轻触/提示震动（设置开关随音效持久化到 `localStorage`）。

---

## 5. Phase 3：Capacitor 工程搭建与 Android 原生配置（预计 0.5–1 天）

### 5.1 初始化 `mobile/` 工程与插件清单

在 `d:\majiang\mobile\` 初始化独立 npm 项目并安装 Capacitor 7 及核心插件：

| 依赖包 | 用途 |
| --- | --- |
| `@capacitor/core`, `@capacitor/cli`, `@capacitor/android` | Capacitor 核心运行时与 Android 工程生成 |
| `@capacitor/app` | 监听返回键拦截与前后台切换事件 |
| `@capacitor/screen-orientation` | 锁定游戏为横屏（`landscape`） |
| `@capacitor/status-bar` | 隐藏系统状态栏，实现全屏沉浸式牌桌 |
| `@capacitor/splash-screen` | 自定义启动画面，消除 WebView 初始化白屏 |
| `@capacitor/haptics` | 摸牌、碰杠胡提示及操作异常的触觉震动反馈 |
| `@capacitor-community/keep-awake` | 对局过程中保持屏幕常亮 |
| `@capacitor-community/text-to-speech` | 桥接 Android 原生中文 TTS 语音播报 |
| `@capacitor/assets`（开发依赖） | 一键生成全尺寸 `mipmap` 应用图标与启动图 |

### 5.2 前端同步构建脚本（`mobile/scripts/sync-web.mjs`）

在 `mobile/package.json` 中提供一键同步与构建脚本（如 `npm run sync`）：
1. 清空并重建 `mobile/www/`；
2. 递归复制 `../public/` 下所有文件，**过滤排除**管理后台文件（`admin.html`、`css/admin.css`、`js/adminApp.js`）；
3. 根据环境变量 `SERVER_ORIGIN` 生成 `mobile/www/runtime-env.js`（写入 `window.__APP_CONFIG__ = { serverOrigin: "..." }`），并在 `mobile/www/index.html` 中作为首个同步脚本加载；
4. 自动执行 `npx cap sync android` 将更新同步到 `mobile/android/app/src/main/assets/public/`。

### 5.3 Android 原生配置文件清单

1. **`mobile/capacitor.config.json`**：
   - `appId`: 如 `com.shuyun.majiang`（待确认）
   - `appName`: `蜀韵茶馆`
   - `webDir`: `www`
   - `android.allowMixedContent`: 仅在测试 HTTP 阶段按需开启
   - `plugins.SplashScreen`: 配置深绿茶馆背景色 `#0b1f18` 与平滑淡出
2. **`mobile/android/app/src/main/AndroidManifest.xml`**：
   - 保留 `android.permission.INTERNET`、`ACCESS_NETWORK_STATE`；
   - 在主 `Activity` 上设置 `android:screenOrientation="sensorLandscape"`（支持正反横屏自动旋转）与 `android:configChanges="orientation|keyboardHidden|keyboard|screenSize|locale|smallestScreenSize|screenLayout|uiMode"`（防止转屏重建 WebView 导致掉线）；
   - 设置软键盘行为 `android:windowSoftInputMode="adjustResize"`。
3. **`mobile/android/app/src/main/res/values/styles.xml`**：
   - 启用全面屏刘海区域延伸 `android:windowLayoutInDisplayCutoutMode="shortEdges"`（API 28+）。
4. **`MainActivity.java`**：
   - 在 `onCreate` 中开启沉浸式全屏（隐藏状态栏与导航栏，支持边缘划出临时显示）；
   - 获取 `this.bridge.getWebView().getSettings()` 设置 `setMediaPlaybackRequiresUserGesture(false)`，保证开局洗牌、对局切换时的音效无需每次二次手势解锁。

---

## 6. Phase 4：真机联调、验收测试与签名打包（预计 0.5–1 天）

### 6.1 联调与验收测试矩阵

| 测试类别 | 验证要点 | 通过标准 |
| --- | --- | --- |
| **账号与进房** | 游客一键入座、注册、登录、退出、房间列表加入、6 位房间码加入 | `localStorage` 持久化 Token，重启 App 自动复连并恢复所在房间 |
| **跨端同桌联机** | 1 台安卓真机 + 1 台 PC 浏览器 + 2 个人机同桌打完一整场 | 出牌、碰杠、抢杠胡、一炮多响、呼叫转移、流局查叫与 Web 端分毫不差 |
| **多分辨率横屏** | 小屏（640×360）、主流挖孔屏（844×390 / 915×412）、平板比例 | 14 张手牌 + 副露单行完整不溢出；牌河、罗盘、提示气泡无遮挡；挖孔区留白安全 |
| **触控与手势** | 单击选牌+再点出牌、上滑出牌、长牌局连续操作、软键盘弹出（登录/聊天） | 无双击缩放误触、无悬停高亮粘滞、软键盘不遮挡聊天输入与提交按钮 |
| **生命周期与断网** | 切至微信/桌面 30 秒再切回；中途断网 10 秒再恢复；物理/手势返回键 | 回前台自动重连并同步最新牌局；返回键先关弹窗/防误退，双击才退出 |
| **视听与功耗** | Web Audio 牌桌音效、原生中文 TTS 播报、震动反馈、20 分钟连续对局 | 无声卡死/延迟叠加现象；对局不息屏；退出牌桌后恢复系统休眠 |

### 6.2 Release 签名与正式 APK 产出

1. **生成签名证书**（切勿提交至代码仓库，已加 `.gitignore`）：
   ```bash
   keytool -genkeypair -v -keystore release.keystore -alias shuyun_key -keyalg RSA -keysize 2048 -validity 10000
   ```
2. **配置 `mobile/android/app/build.gradle`**：
   - 从本地未追踪文件 `keystore.properties` 或 CI Secrets 读取 `storeFile`、`storePassword`、`keyAlias`、`keyPassword`；
   - 规范 `versionCode` 与 `versionName`（如 `1` / `1.0.0`），开启混淆/压缩优化（WebView 壳工程代码少，注意保留 Capacitor 反射类规则）。
3. **打包产物**：
   - 在 `mobile/android` 下执行 `.\gradlew.bat assembleRelease`（Windows）输出签名 APK（预计大小 **5–8 MB**）；
   - 在多台真实安卓设备通过 `adb install` 或扫码下载安装验证 Release 包（重点检查 Release 包禁用调试后请求云服务器 HTTPS/WSS 与 TTS 是否正常）。
4. **后续版本提醒（可选增强）**：
   - 日后若修改了前端资源并发布新 APK，可在云服务器 `/api/public/config`（[api.js](file:///d:/majiang/src/routes/api.js#L67-L76)）增加 `minAppVersion` 与 `latestAppVersion` 字段，App 启动时比对并提示更新下载。

---

## 7. 工期排期汇总与动工前需确认事项

### 7.1 总体排期估算

| 阶段 | 工作内容 | 预计耗时 |
| --- | --- | --- |
| **Phase 0** | 安装 Android SDK / 配置 CI、确认云端 HTTPS/WSS | 0.5 天 |
| **Phase 1** | 后端 CORS 中间件改造与自动化单测 | 0.25 天 |
| **Phase 2** | 前端运行时解耦、横屏矮屏 CSS、上滑出牌、TTS 适配、返回键与重连 | 1–1.5 天 |
| **Phase 3** | `mobile/` Capacitor 工程初始化、插件集成、图标启动图与原生配置 | 0.5–1 天 |
| **Phase 4** | 真机多机型联调验收与签名 Release APK 打包 | 0.5–1 天 |
| **合计** | — | **约 2.75–4.25 个工作日** |

### 7.2 动工前需要您确认的 4 项配置

1. **云服务器访问地址与协议**：目前云服务器是否已配置域名与 HTTPS / WSS？（例如 `https://mj.yourdomain.com`，还是暂时通过 `http://公网IP:端口` 访问？）
2. **屏幕方向偏好**：是否采用**全应用统一横屏**（推荐，主流麻将 App 体验一致），还是登录/大厅保持竖屏、仅进入牌桌后自动切为横屏？
3. **App 基础信息**：应用名称（默认「蜀韵茶馆」）、包名（如 `com.shuyun.majiang`），以及是否已有自定义应用图标素材？
4. **打包方式选择**：在本机安装 Android Studio / SDK 本地编译出包，还是配置 GitHub Actions 云端自动构建 APK？
