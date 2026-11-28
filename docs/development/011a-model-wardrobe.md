# 岛屿与宿舍角色衣柜

两份源目录包含 394 个 GLB。根据角色身份、预制件类型和贴图完整性归并为 99 个角色、186 套可穿戴外观。桌宠使用完整着装预制件。重复导出、未贴图的 FBX 派生件、附带道具的演出场景和第一人称模型零件不计为独立服装。

埃吉尔的岛屿和宿舍外观汇总到同一身份，共五套。其中原来上架的两份模型保持字节一致。同一角色可免费添加一次，在宠物馆的角色档案内选择服装。换装只更新外观字段，继续用同一个宠物 ID。

SQLite v17 为已拥有的两版埃吉尔保留一个可操作伙伴，优先保留原主宠。承接两者中较高的经验和好感。原先两条记录的索引和冻结旅行继续保留，合并前的事件、图鉴和战报可在历史筛选中查看。选择的旧版外观继续显示，归档档案身上的装备退回共享背包。

本地重新暂存碧蓝航线 GLB，或核验当前资源后打包。运行命令的参数为包含 `island/characters` 与 `dorm3d/characters` 的源目录。今汐加入后，首次暂存完整模型库需同时提供鸣潮源目录，见[今汐的两套桌宠外观](011e-jinxi-wardrobe.md)。今汐已暂存时可继续使用下列命令。

```powershell
node apps/desktop/scripts/import-model-library.mjs "<Azurlane-3D-Models>"
node apps/desktop/scripts/import-model-library.mjs "<Azurlane-3D-Models>" --check
pnpm --filter @pet-desktop/desktop package:win
```

GLB 暂存目录是 `apps/desktop/model-library`。安装包将其放在应用资源目录中，供桌宠按需读取。预览图和可核验的模型目录随代码提供。

数据结构见 [ADR 0006](../adr/0006-model-wardrobe.md)。

## 验证

- Windows Electron WebGL 批量逐套渲染 186 个模型，生成对应的透明预览图。校验了暂存的 186 个 GLB 的长度和 SHA-256。
- 用上一版的独立存档实测合并埃吉尔、保留原主宠和自定义昵称、换装并重启恢复。实测免费添加大凤、加载天狼星桌宠和角色库搜索。SQLite 测试验证 99 个角色均能添加且每个身份仅拥有一次。
- 2492 项自动化测试通过，3 项按环境条件跳过。Windows x64 安装包包含模型库，可离线读取服装。
