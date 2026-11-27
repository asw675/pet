# Cubism Web 本机外观预览

桌宠接受包含 `cubism` 变体和静态保底图的资源包。Cubism Web 预览通过官方 Framework 渲染模型，接入呼吸、眨眼、窗口内跟视、语音口型和睡眠状态。同一动作组有多个动作时，桌宠会打乱顺序并避免连续重复。待机动作会自动轮换。跟视叠加到动作的头部角度上，语音可进一步张开动画中的嘴形。

## 准备资源包

从 Cubism Editor 导出 `.model3.json` 和同目录的 `.moc3`，保留贴图与动作的相对目录结构。贴图使用 8 位 RGBA PNG，单张边长最多 2048 像素。眼睛和口型支持模型配置中声明的 `EyeBlink` 与 `LipSync` 参数组。 [Cubism 官方模型读取文档](https://docs.live2d.com/en/cubism-sdk-manual/model-web/)

在项目根目录运行以下命令，为当前角色生成可选外观，输出目录须尚未存在。

```powershell
node apps/desktop/scripts/prepare-cubism-pack.mjs '<model3.json>' '<new-pack-directory>' 1.2.0 aegir-island
```

桌宠设置中的「导入资源包目录」可导入生成的版本。准备工具会复用当前角色的静态图和点击区域。模型尺寸、裁切或站姿有差异时，请在 `manifest.json` 复核 `logicalSize`、`anchor` 和 `hitRegions`。内置角色更换与已移除的星咏预览包见 [埃吉尔 3D 桌宠](004j-aegir-desktop-3d.md)。

## 启用本机预览

浏览官方页面并按其协议获取 Cubism SDK for Web 5 R5，将其解压到本机。SDK 根目录应包含 `Core/live2dcubismcore.js`、`Framework/src` 和 `Framework/Shaders/WebGL`。[Cubism Web SDK 官方下载](https://www.live2d.com/en/sdk/download/web/)

在同一 PowerShell 会话中设置经核对的本地 Core 路径和散列，然后启动桌宠开发进程。

```powershell
$env:PET_DESKTOP_CUBISM_WEB_SDK = 'C:\Live2D\CubismSdkForWeb-5-r.5'
$env:PET_DESKTOP_CUBISM_CORE_SHA256 = (Get-FileHash (Join-Path $env:PET_DESKTOP_CUBISM_WEB_SDK 'Core/live2dcubismcore.js') -Algorithm SHA256).Hash
pnpm --filter @pet-desktop/desktop dev
```

开发服务器通过本地环回地址提供框架和着色器。资源包只含角色数据，MOC3 一致性由官方 Core 检查。正式打包版以及 Core、模型或 GPU 初始化失败时，桌宠采用资源包内可用的后备画面。[Cubism MOC3 一致性文档](https://docs.live2d.com/en/cubism-sdk-manual/moc3-consistency/)
