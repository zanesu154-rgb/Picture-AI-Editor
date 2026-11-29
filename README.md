# Picture-AI-Editor — MCBE 图鉴与 UI 贴图 AI 汉化工作台

本地运行的 Minecraft Bedrock Edition (MCBE) 图鉴与 UI 贴图 AI 汉化工作台。  
采用 **「视觉大模型生成/修正 Python 渲染脚本 → 本地 Pillow + NumPy 1-bit 精确渲染」** 流水线，杜绝图像生成模型的重绘糊字与图标损毁问题。

## 核心特性

1. **API 与 `SKILL.md` 规范管理**
   - 支持自定义 **OpenAI 兼容格式** 与 **Gemini 原生接口**（可配置 Base URL、API Key、视觉模型并一键测试连通性）。
   - 内置实战打磨的 `mcbe-guidebook-localization.md` 规范，支持导入、编辑与多选启用本地 `SKILL.md`，自动注入系统提示词。
2. **附加包导入、JSONC 继承树解析与智能筛图**
   - 支持拖拽 `.mcaddon`（含嵌套 `.mcpack`）/ `.mcpack` / `.zip` 或本地解包目录。
   - 移植参考 `easy-see-jsonUI` 的 **JSONC 容错解析器** 与 **UI 继承树展开引擎**（`@namespace.template`、`$var|default`、`_global_variables.json`），自动提取 `texture`、`uv`、`uv_size`。
   - **智能贴图初筛（解决“哪些图该汉化”）**：结合 JSON UI 引用、**实体翻页书图鉴识别**（`entity/*.json`）、9-slice / 自定义表单小图标排除以及 NumPy 像素文字行带检测，自动分为「建议汉化 / 待人工确认 / 可跳过」，并支持 **AI 视觉批量复筛**。
   - 自动解析 `texts/zh_CN.lang` 与 `en_US.lang` 生成双语标准词表；支持翻页书等贴图的手动 UV 网格切分。
3. **1-bit 像素工具库 & 预置字体管理**
   - 预置 **Unifont** 与 **Fusion Pixel 8px / 10px / 12px** 字体配置，支持一键自动下载或离线放入 `data/fonts/`，并提供 1-bit 实时预览。
   - 内置 `pixel_toolkit`（`fontmode="1"`、`(-1,+1)` 阴影、两段垂直渐变、防行首标点换行 `lh=11`、`orig_arr` 图标列保护、空白底纹还原、UV 边界自动审计）。
4. **多视图预览与可视化批注返修**
   - **并排对比** / **叠层差异高亮** / **模拟游戏内 UV 切片卡片预览** 三视图切换。
   - 直接在画布上点击或拉框标注，提交返修时自动裁剪 `(x, y, w, h)` 原图局部 + 当前局部并附带当前 Python 脚本发给 AI 做精准局部修正。
   - 支持直接手改 Python 脚本并本地秒级重跑。
5. **版本快照与无损导出**
   - 每次修改自动落盘不可变版本快照（PNG + 脚本 + 审计结果），支持一键回退。
   - 支持导出原结构回写的 `.mcaddon` / `.zip`，或轻量独立汉化覆盖 `.mcpack`。

## 本地一键启动

```bash
# 生产单端口模式（自动安装依赖并构建前端，访问 http://127.0.0.1:8765）
./start.sh
# 或跨平台运行：
python3 run.py

# 开发模式（后端 :8765 + Vite 热更新 :5173）
python3 run.py --dev
```

## 运行后端测试

```bash
.venv/bin/pytest -v
```