# 扫描喵 · iPhone 开发版

<img src="assets/mascot.png" width="108" align="right" alt="扫描喵奶牛猫图标">

把拍到的纸张整理成能逐行校对的中文文稿。扫描照片先校正纸边与透视，文字识别保留原行对照，手绘图和签名可在排版时保留原迹。导出前请人工核对姓名、日期、金额和签名位置。

这份私有仓库供开发者审阅和真机测试。版本 1.0.0，使用 Expo SDK 58、React Native 0.88 和 JavaScript。内置样张与识别资源已包含在仓库里。无需获取参与者提交的手稿。

## 在手机上预览

测试环境为 Node.js 24 和 npm 11。先取得该仓库访问权限，再执行以下命令。

```sh
git clone https://github.com/Konglai-55/scanmiao.git
cd scanmiao
npm ci
npx expo start --go --lan
```

用兼容 SDK 58 的 Expo Go 预览。电脑和 iPhone 连接同一个局域网，用 iPhone 相机扫描终端二维码。首次打开文字识别时需要从开发机加载约 53 MB 的资源，请保持开发服务运行。

1. 在「我的」中选「试扫样张」，在「扫描调整」中确认纸边，点「加入文档」。
2. 点「提取文字」，核对原行、疑字和重复词。需要保留手写签名时，先在扫描调整阶段圈选保护区域。
3. 回到草稿，选择「排版成页」，对照原稿布局和智能重排，检查图文位置及导出文件。

## 交给 iOS 开发者

仓库未绑定个人 Expo 云项目或 Apple 开发团队。预览无需签名。准备独立测试包时，请先与项目负责人确定测试用的 Bundle ID，在 `app.json` 中设置 `expo.ios.bundleIdentifier`，使用团队自己的开发工具和签名配置。iOS 原生工程由 Expo 生成。

- 使用 Mac 和 Xcode 本地构建时，可在完成依赖安装后运行 `npx expo run:ios --device`，选择已连接的设备及可用的开发团队。
- 使用 [Expo Ad Hoc 内部分发](https://docs.expo.dev/build/internal-distribution/) 时，请先登记测试设备，构建后分享限指定设备安装的链接。
- 账号密码、验证码、私钥、证书和描述文件都不应提交到 Git。当前快照不含已签名 IPA、个人 EAS 工程配置、服务器部署信息或外部实拍测试集。
- 本仓库用于审阅。正式发布前请确认素材及第三方模型的分发授权，并补做独立安装、断网首次启动、相机权限、连续扫描及 Word/PDF 导出验收。

## 从哪里读代码

| 模块 | 文件 |
| --- | --- |
| 应用入口、页面切换与文档 | [App.js](App.js)、[Library.js](Library.js)、[Draft.js](Draft.js)、[documents.js](documents.js) |
| 连拍、纸边与图像校正 | [ScanCamera.js](ScanCamera.js)、[detector.js](detector.js)、[editor.js](editor.js)、[ink.js](ink.js) |
| 中文手写识别与原行核对 | [TextReader.js](TextReader.js)、[ProofText.js](ProofText.js)、[LineReview.js](LineReview.js) |
| 原迹保护与局部重读 | [RegionReview.js](RegionReview.js)、[protection.js](protection.js)、[reread.js](reread.js) |
| 版面和导出 | [Typesetter.js](Typesetter.js)、[public/edit.html](public/edit.html)、[pdf.js](pdf.js) |
| 隐私说明、依赖和授权 | [privacy.json](privacy.json)、[第三方声明](vendor/notices.json)、[识别组件许可](vendor/OCR-LICENSES.txt) |

iPhone 使用 `vendor/reader.html`，桌面编辑页另用 `vendor/ocr.html`。这两个文件已包含打包资源，克隆后可直接使用。请保留 `.gitattributes` 的换行设置，许可文本按字节位置读取。部分离线生成脚本需要独立的上游模型和词表，正常运行无需重新生成。

## 本地检查

```sh
npm run lint
node qa/core.cjs
node qa/figure-edge.cjs
node qa/repeats.cjs
node qa/ink-pair.cjs
node qa/mark-flow.cjs
node qa/profile.cjs
npx expo export --platform ios --output-dir dist
```

这些检查覆盖快门与原迹保护、图形边缘、同稿联查、原行对照、签名交互和隐私说明。最后一条命令可在 Windows 导出 iOS 的 JS 和静态资源，完整签名安装仍要在设备上验证。

根目录的 [LICENSE](LICENSE) 随原 Expo 模板保留。第三方组件、模型和素材各自的授权范围请单独核对。
