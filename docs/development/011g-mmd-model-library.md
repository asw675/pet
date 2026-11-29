# 官方 MMD 模型合集

用户提供的《尘白禁区》《深空之眼》《胜利女神：妮姬》模型归入 53 个角色、105 套外观。83 套为带骨骼的 3D 模型，22 套为原分层图的 Q 版静态外观。角色库合计 153 个角色、293 套外观。Q 版与常规比例、不同服装和变身版本共用角色档案。服装编号按导入清单固定，更新清单时应沿用既有编号。

PMX 的嵌入转换保留网格、三角面、UV、漫反射贴图、层级骨骼和主要权重。程序动作通过 MMD 的人体关节名绑定，格式转换使用线性蒙皮。VMD、MMD 物理、IK、描边、球面贴图和原专用着色在此导入中未启用。10 个同行 Blender 文件及夏日 Doro 的 FBX 对应有 PMX 副本。独立道具和空白检测 PMX 不生成伙伴，重复发布的同一外观优先选较新版。

25 个 Spine 编辑工程中有 4 份重复。21 个不同的工程使用配套分层图的合成外观，其中克罗瑞娜另有源分层图差分。菜单里的「Q 版静态」表示这些素材以 2D 图像展示。合集中的 JSON 是 Photoshop 拆图辅助文件。Spine 自带的时间轴仍需要用编辑器导出运行时数据。 [Spine 导出文档](https://esotericsoftware.com/spine-export)

## 重建

使用带 NumPy 和 Pillow 的 Python，以及项目的 Node 依赖，按以下顺序执行。GLB 暂存到未纳入版本库的 `apps/desktop/model-library`，安装包将该目录的模型带到本地。转换和生成图鉴均可离线完成。

```powershell
python apps/desktop/scripts/convert-mmd-library.py "<模型合集>"
node apps/desktop/scripts/render-mmd-portraits.mjs
node apps/desktop/scripts/import-model-library.mjs "<AzurLane-3D-Models>" --wuthering-waves "<WutheringWaves-Models>"
node apps/desktop/scripts/import-model-library.mjs "<AzurLane-3D-Models>" --wuthering-waves "<WutheringWaves-Models>" --check
pnpm --filter @pet-desktop/desktop package:win
```

## 验证

105 套外观均通过资源校验和桌宠加载器的代码测试。使用真实 GLB 在无窗口环境运行渲染适配器，检查每套的预览与动作菜单。83 套骨骼模型的挥手测试均完成播放，并采样到网格移动。对图鉴预览进行了离线检查。全量测试 2,537 项通过，3 项按环境跳过。类型检查与生产构建通过。Windows 桌面界面目测和高面数服装的 GPU 性能仍待实测。

解包 Windows x64 安装程序，核对包内应用档案及全部 293 个 GLB 的 SHA-256。原生运行时和辅助程序通过安装包校验脚本。
