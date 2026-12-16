# Function Calling、原生 Tools 与 MCP：Harness 如何串联工具调用闭环

在上一篇里，我们把智能体拆成了两个核心角色：**房间里只会写字条的聪明脑袋（Model）**，以及**围着它搭建的工作设施（Harness）**。

但在实际工程里，大家经常被另外三个词绕晕：**Function Calling**、**原生 Tools** 和 **MCP**。它们到底谁管谁？模型到底知不知道 MCP 的存在？

> [!IMPORTANT] 全篇只需要记住一句话
> **Function Calling** 解决“聪明脑袋和工作设施怎么沟通”；**MCP** 解决“工作设施和外部工具怎么对接”；而 **Harness** 是把这两头串起来的中间调度台。

---

## 一、先从痛点开始：聪明脑袋够不着外面的世界

最开始调用大模型 API 时，我们只能给它发纯文本消息——比如问一句 *“北京今天天气怎么样？”*。

但模型只是个关在房间里的聪明脑袋，它**既不能上网，也不能读本地文件，更查不了数据库**。如果只靠它自己硬猜，结果要么瞎编，要么直接说“我不知道”。

要让它真正帮我们干活，必须先解决一个问题：**怎么让房间里的脑袋，指挥外面的程序去干活？**

---

## 二、第一层交互：给脑袋一张“能力菜单”（原生 Tools & Function Calling）

既然脑袋出不了房间，最自然的办法就是**递纸条**：

1. **发菜单（Tools）**：每次问模型问题时，顺便附带一份清单——*“外面现在有这些工具可用，每个工具叫什么、能干嘛、需要填什么参数”*。
2. **写纸条（Tool Calls）**：模型看懂后，不直接回答用户，而是回一张纸条——*“请帮我调用 `get_weather`，参数填 `city = 北京`”*。

用最简化的请求与返回来看，就是这样：

```javascript
// 1. 发给模型：问题 + 能力菜单（tools）
{
  messages: [{ role: "user", content: "帮我查询北京的天气" }],
  tools: [{
    type: "function",
    function: {
      name: "get_weather",
      description: "查询指定城市的天气",
      parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] }
    }
  }]
}

// 2. 模型返回：不是最终答案，而是一张调用纸条（tool_calls）
{
  tool_calls: [{
    id: "call_001",
    type: "function",
    function: { name: "get_weather", arguments: '{"city":"北京"}' }
  }]
}
```

到这里，这三个词的边界就非常清楚了：

| 概念 | 通俗理解 | 角色 |
| --- | --- | --- |
| **原生 Tools** | 递给模型的“能力菜单” | **输入** |
| **Tool Calls** | 模型回传的“点菜纸条” | **输出** |
| **Function Calling** | 模型看懂菜单并写出纸条的能力 | **交互机制** |

> [!TIP] 记住这句口诀
> **Tools 是输入，Tool Calls 是输出，Function Calling 是让模型学会“看菜单写纸条”的机制。**

---

## 三、第二层演进：谁来跑腿？从“Harness 全包”到“接入 MCP”

纸条写出来了，**谁去真正跑腿干活？**——答案是 **Harness**。

每个工具在工程上都包含两半：一半是给模型看的**说明书（Schema）**，另一半是真正干活的**执行代码（Execute）**。

### 1. 没有 MCP 时：Harness 自己包办一切

在没有 MCP 之前，如果你想让智能体能读本地文件、查 GitHub、查数据库，Harness 就得亲自把这三件事的**说明书**和**对接代码**全写一遍：
- 每接一个新系统（比如再加个钉钉、飞书、Jira），Harness 就要多维护一套 API 适配代码；
- 工具一多，Harness 自己就变成了一个臃肿的大杂烩。

### 2. 引入 MCP 后：请来“标准化外包团队”

**MCP（Model Context Protocol）** 干了一件很纯粹的事：**给外部工具定了一套通用插口（就像电脑上的 USB 接口）。**

- 外部工具的说明书（Schema）和干活代码（Execute），全部打包交给独立的 **MCP Server**；
- Harness 自己不再写各种系统的对接代码，只需要内置一个通用的 **MCP Client**，就能一口气连上 GitHub、数据库、钉钉等各种 MCP Server。

> [!NOTE] 打破最常见的误区
> **引入 MCP 之后，模型需要学习 MCP 协议吗？完全不需要！**
> 模型依然只认自己最熟悉的“能力菜单（原生 Tools）”和“写纸条（Tool Calls）”。把 MCP 翻译成原生 Tools、再把纸条转发给 MCP Server，全在 **Harness 内部** 悄悄完成。

---

## 四、串起来看一遍：MCP 如何通过 Harness 与模型配合？

假设用户问了一句：**“帮我查询 GitHub 上最近的 10 个 Issue。”**

整个闭环在 Harness 的调度下，只走这 5 步：

1. **拉取菜单（工具发现）**：Harness 通过 MCP Client 问 GitHub MCP Server 要一份清单（`tools/list`），拿到工具名、描述和参数结构。
2. **翻译菜单（格式转换）**：Harness 把这份 MCP 清单翻译成模型认识的**原生 `tools` 格式**，并在内部记一张小账本（比如记下：`github_list_issues` 对应 `github` 这个 Server 的 `list_issues`）。
3. **模型点菜（第一次推理）**：Harness 把用户的问题 + 翻译好的 `tools` 菜单发给模型；模型看懂后，返回一张纸条（`tool_calls`），点名要调 `github_list_issues`。
4. **Harness 跑腿（调用 MCP）**：Harness 拿到纸条，翻一下小账本，发现这是个 MCP 工具，于是通过 MCP Client 向 GitHub MCP Server 发起 `tools/call`，拿到真正的 Issue 数据。
5. **汇报结果（第二次推理）**：Harness 把查到的结果打包成工具消息（`role: "tool"`），连同前面的对话一起递回给模型。模型拿到真实数据后，组织语言回复用户。

```mermaid
sequenceDiagram
    participant U as 用户
    participant H as Harness（调度中心）
    participant L as Model（聪明脑袋）
    participant M as MCP Server（外部工具）

    H->>M: 1. 拉取工具清单 (tools/list)
    M-->>H: 返回工具描述与参数结构
    H->>H: 2. 翻译成原生 tools 并记下路由映射

    U->>H: 帮我查询 GitHub 上最近的 10 个 Issue
    H->>L: 3. 发送问题 + 原生 tools 菜单
    L-->>H: 返回纸条 (tool_calls: github_list_issues)

    H->>M: 4. 查映射后发起调用 (tools/call)
    M-->>H: 返回真实的 Issue 数据

    H->>L: 5. 历史消息 + 工具返回结果
    L-->>H: 结合真实数据生成最终回答
    H-->>U: 展示给用户
```

---

## 五、一张表收尾

| 概念 | 一句话定位 | 它管哪一段？ |
| --- | --- | --- |
| **Function Calling** | 模型看懂菜单并输出调用纸条的机制 | 模型 ↔ Harness |
| **原生 Tools** | Harness 递给模型的“能力菜单”格式 | 模型 ↔ Harness |
| **MCP** | 统一发现和调用外部工具的通用协议 | Harness ↔ 外部工具 |
| **Harness** | 翻译菜单、路由调用、回传结果的调度中心 | 串联全局 |

**最后确认两个最核心的工程事实：**
1. **MCP 最终也是转成原生 Tools 给模型看的**——模型只管看菜单写纸条，根本不用关心背后是本地函数还是 MCP。
2. **模型决定调什么，Harness 决定怎么调**——解析纸条、权限审批、发起 MCP 请求、把结果喂回模型，全都是 Harness 的职责。
