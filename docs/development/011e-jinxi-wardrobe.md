# 今汐的两套桌宠外观

2026-11-28。宠物馆的角色库新增「今汐」，可免费添加一次。默认外观为白金（10011），另一套为粉紫（20011）。这两个名称按模型配色区分。领取后可在档案点击「显示桌宠」，在桌面悬停菜单点击「换装」。切换外观沿用同一个伙伴和养成数据。

## 资源与打包

将包含 `角色/Jinxi` 的鸣潮源目录传给导入器。它读取指定的两个 GLB，核对原始 SHA-256 后原样复制。角色库现在有 100 个角色和 188 套外观。模型文件与其他衣柜 GLB 一样在本地暂存，安装包自带模型。每套外观有一张由原模型离线渲染的透明预览图。

```powershell
node apps/desktop/scripts/import-model-library.mjs "<AzurLane-3D-Models>" --wuthering-waves "<WutheringWaves-Models>"
node apps/desktop/scripts/import-model-library.mjs "<AzurLane-3D-Models>" --wuthering-waves "<WutheringWaves-Models>" --check
pnpm --filter @pet-desktop/desktop package:win
```

第二套模型为 36,818,008 字节。角色包和 IPC 共用 36 MiB 的 GLB 上限，每套加载时均校验大小、摘要和 GLB 结构。两份文件都包含骨架和贴图，动画片段和表情形变目标数均为零。桌宠用已有的骨骼动画处理点击、视线跟随和行走。

## 验证

用原文件核对了全部暂存资源和生成目录。测试从主进程读取今汐的两份实际 GLB，经过桌宠桥接和角色包解析，检查了 3D 模型和各自的预览图。SQLite 集成测试覆盖免费添加、桌面换装、重启后读回与循环切回。全量测试 2,529 项通过，3 项按环境跳过。类型检查及生产构建通过。本轮通过代码验收，未启动图形界面。

Windows x64 安装包内列出了 188 个衣柜 GLB。从安装包提取今汐的两个模型后，分别与用户提供的原件比对，SHA-256 均一致。提取的应用档案与本次构建一致，包含两套外观各自的预览图。
