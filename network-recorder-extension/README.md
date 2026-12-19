# Network Request Recorder（浏览器请求录制导出插件）

基于 Chrome Manifest V3 与 `chrome.debugger`（Chrome DevTools Protocol `Network` 域）实现的浏览器插件，可完整录制网页的后续所有网络请求（包括**请求头、请求体 `postData`、响应状态、响应头、响应体 `responseBody`**），并在停止录制时**自动下载导出**为 JSON 或 HAR 1.2 文件。

## 安装步骤（Chrome / Edge）

1. 打开浏览器扩展程序管理页：
   - Chrome：`chrome://extensions/`
   - Edge：`edge://extensions/`
2. 打开右上角 **「开发者模式」**。
3. 点击 **「加载已解压的扩展程序」**，选择本目录：`network-recorder-extension`。
4. 建议将该插件固定（Pin）到浏览器工具栏，方便随时查看录制状态和捕获数量。

## 使用方法

1. 打开目标网页（`http://` 或 `https://`）。
2. 点击工具栏中的插件图标，按需选择：
   - **录制范围**：`当前标签页` 或 `所有网页标签页`
   - **请求过滤**：`全部请求（含静态资源）` 或 `仅 Fetch / XHR 接口`
   - **导出格式**：`JSON`（结构化，直接查看请求体/响应体）或 `HAR 1.2`（可直接导入 Chrome DevTools Network 面板）
3. 点击 **「开始录制」**，随后在网页中正常操作；图标徽章会实时显示已捕获请求数。
4. 操作完成后，点击 **「停止录制并自动导出」**，浏览器会自动下载 `network-recording-YYYYMMDD-HHMMSS.json`（或 `.har`）到默认下载目录。

## 注意事项

- 录制期间浏览器顶部会出现“正在调试此浏览器”的提示横幅，这是 Chrome 使用 `debugger` API 读取完整响应体时的原生安全提示；若手动点击横幅上的“取消”，单标签页模式下会自动停止并导出已录制内容。
- 无法附加到浏览器内置页面（如 `chrome://`、`edge://`、空白新标签页）。
- 二进制响应（如图片、字体等）在导出时会以 `base64Encoded: true` 保存 Base64 内容；`204 No Content`、重定向或被取消的请求没有响应体，会正常保留元数据。
