# 🌱 RecallRoot

**知识树 × 艾宾浩斯遗忘曲线** —— 面向 K-12 及大学生的知识体系管理与智能复习工具。

## 核心理念

把零散的知识点组织成**可视化的树状结构**，结合**艾宾浩斯遗忘曲线**自动安排复习计划，让记忆更牢固、学习更有条理。

## 功能特性

- **📚 学科管理** —— 创建学科，自定义颜色标签，灵活组织学习内容
- **🌳 交互式知识树** —— SVG 思维导图，章节 + 知识点层层展开，支持拖拽平移、缩放
- **🧠 艾宾浩斯智能复习** —— 基于 `[0, 1, 2, 4, 7, 15, 30]` 天间隔自动排期，列表模式 + 闪卡模式双模式复习
- **🟢 记忆强度可视化** —— 节点颜色反映掌握程度（绿=熟练，黄=一般，红=薄弱）
- **🤖 AI 知识助手** —— 接入 OpenAI 兼容 API（支持 DeepSeek 等），AI 分析图片/文本提取知识点，智能推荐学习路径
- **📊 学习统计** —— 连续打卡、学科分布、复习趋势一目了然
- **📱 响应式设计** —— 桌面端 + 移动端均可使用

## 技术栈

| 层级 | 技术 |
|------|------|
| 后端 | Python · Flask |
| 数据库 | SQLite |
| 前端 | Vanilla JS · Tailwind CSS · SVG |
| AI | OpenAI 兼容 API（DeepSeek / GPT-4o 等） |
| 部署 | Railway |

## 项目结构

```
RecallRoot/
├── app.py              # Flask 后端 API
├── requirements.txt    # Python 依赖
├── static/
│   ├── index.html      # 前端页面 + CSS
│   └── app.js          # 前端交互逻辑
└── knowledge.db        # SQLite 数据库（自动创建）
```

## 快速开始

### 1. 安装依赖

```bash
pip install -r requirements.txt
```

### 2. 启动服务

```bash
python app.py
```

浏览器打开 `http://127.0.0.1:5050`

### 3. 配置 AI（可选）

启动后在设置页填入你的 API 信息：

- **API Base URL**：`https://api.deepseek.com/v1`（如使用 DeepSeek）
- **API Key**：你的 API 密钥
- **模型**：`deepseek-chat`

支持任何兼容 OpenAI Chat Completions 格式的 API。

## 艾宾浩斯复习机制

每个知识点在初次学习后，按照以下间隔自动安排复习：

```
第 0 天 → 第 1 天 → 第 2 天 → 第 4 天 → 第 7 天 → 第 15 天 → 第 30 天
```

每次复习时，根据掌握程度选择「熟练 / 一般 / 薄弱」，系统自动调整下次复习日期。连续 7 轮全部「熟练」则该知识点标记为已掌握。

## 部署

### Railway 部署（推荐）

1. Fork 本仓库
2. 在 [Railway](https://railway.com) 中连接 GitHub
3. 选择本仓库，Railway 自动检测 Python 项目并部署
4. 部署完成后获得 `xxxxx.up.railway.app` 公网地址

### 注意事项

- 数据库文件 `knowledge.db` 不在 Git 仓库中，每个环境独立
- 部署后需在新环境重新配置 AI API Key
- Railway 免费额度为每月 $5，MVP 阶段通常够用

## License

MIT
