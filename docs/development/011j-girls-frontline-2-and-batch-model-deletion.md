# 011J 少前 2 模型、原版动作与批量删除

使用用户提供的本地导出。角色索引读取 `models.jsonl`，动作与 Avatar 索引读取 `对象清单.csv`。带骨架和贴图的独立角色 GLB 可直接转换。分体模型读取 Avatar 的层级及绑定姿势，并逐部件检查骨骼哈希和绑定矩阵。默认外观、宿舍外观和编号服装共用角色 ID。

本次导入新增 173 个角色和敌方单位、184 套外观。其中 106 套含 1,451 个原版骨骼动作片段，其余 78 套使用现有的桌宠动作。没有可核对的贴图组合、缺少完整模型或依赖游戏运行环境的源文件留在原目录。

转换器使用本机 Python、NumPy、Pillow 和源导出的 `bind_action_to_glb.py`。独立 GLB 收拢贴图和实际场景引用，保留最高可用细节。动作档案只读取 AnimationClip 和 Avatar 的 JSON。原档案中的程序集、游戏状态机、场景和特效不随应用分发。

对有动画的源 GLB 保留动作片段及骨骼曲线。其余候选片段依据角色、外观和骨架路径确认至少 90% 有效绑定后才编入 GLB。转换时约束根部水平位移，避免动作把桌宠移出窗口。应用在动作菜单显示当前外观的原版动作，兼容的待机动作可循环。游戏特有的材质、面部轨道、碰撞和场景事件保留在源档案中。

先运行 `apps/desktop/scripts/convert-girls-frontline-2.py`，通过 `--binder` 指向源导出所用的绑定脚本目录，`--library` 指向 `apps/desktop/model-library`，`--index` 指向 `apps/desktop/scripts/girls-frontline-2-identities.json`。`--report` 写出每套来源、动作名称和未能转换的候选。接着运行现有的 `import-model-library.mjs` 生成模型大小和 SHA-256，使用 `render-mmd-portraits.mjs --girls-frontline-2` 验证 GLB 并生成静态预览。

「模型资源」页支持逐套勾选、全选本页和跨页保留。批量删除由已安装应用的控制中心发起，仅弹一次原生确认。主进程逐个移到系统回收站，处理结束后统一广播资源状态，界面保留失败项以便重试。
