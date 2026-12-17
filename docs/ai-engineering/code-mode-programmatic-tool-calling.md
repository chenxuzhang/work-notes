# Code Mode：从“逐次递纸条”到“一次性写程序”的工具调用进化

在上一篇里，我们已经看清了 **Function Calling + MCP** 的工作方式：Harness 给模型发一份“能力菜单”，模型看懂后一张张递出“点菜纸条（`tool_calls`）”，Harness 负责跑腿并将结果递回房间。

这套机制已经能让 Agent 正常工作了，但只要接的工具一多、任务稍微复杂一点，就会暴露出三个绕不开的瓶颈。**Code Mode** 就是为了解决这三个瓶颈而出现的。

> [!IMPORTANT] 一句话看清 Code Mode 的本质
> 传统模式是模型**一次下达一个动作**（递纸条）；Code Mode 改变了指令的粒度——让模型**直接写一段包含循环、判断和数据处理的程序**，交给 Harness 的沙箱一次性跑完，只把最终结果还给模型。

---

## 一、传统“递纸条”模式遇到了哪三个瓶颈？

假设 Harness 接入了 GitHub（80 个）、钉钉（120 个）、数据库（30 个）等系统，一共 **500 个 MCP 工具**。按传统方式把它们全部转成原生 `tools` 塞给模型，会立刻遇到三个问题：

### 1. 菜单太厚，还没干活脑容量先占满了
每个工具都要附带名称、用途和参数说明。按平均每个工具 300 Token 计算：
**500 个工具 × 300 Token = 150,000 Token**。

哪怕用户只问了一句“帮我查下 GitHub 的 Issue”，模型每次推理都得先吞下 15 万 Token 的无关菜单——不仅上下文被占满、响应变慢、费用飙升，相似工具一多还更容易选错。

### 2. 简单的 `for` 循环，也要模型反复推理十几次
假设用户提了一个需求：**“查 GitHub 最近 10 个 Issue，分别拉取它们的评论，按参与评论人数排名前三。”**

在传统模式下，模型先调一次 `list_issues` 拿到 10 个 Issue，接着要再调 10 次 `list_comments`（哪怕支持并行，模型也得参与中间调度），最后再自己数人头排序。**明明几行 `for` 循环就能解决的事，却反复让大模型参与决策。**

### 3. 大量中间数据，全得从模型上下文里过一遍
如果这 10 个 Issue 每个有 100 条评论（每条 200 Token），光中间拉回来的评论数据就有 **200,000 Token**。

而用户真正要的，只是最后前三名的统计结果（几十个 Token）。让模型吞下 20 万 Token 的原始数据去做去重、计数和排序，既昂贵又不稳定——这些恰恰是传统代码最擅长的事。

---

## 二、Code Mode 怎么破局？让聪明脑袋直接写代码

既然大模型本身就极其擅长写代码，那为什么不让它直接把“调用顺序 + 循环控制 + 数据处理”写成一小段程序？

对比一下两种模式下的模型输出：

- **传统 Function Calling**（模型只表达“我要调一次工具”）：
  `github_list_issues({ limit: 10 })`
- **Code Mode**（模型直接写出完整处理逻辑）：
  ```javascript
  const issues = await tools.github.list_issues({ limit: 10 })
  const results = []

  for (const issue of issues) {
    const comments = await tools.github.list_comments({ issue_id: issue.id })
    results.push({
      title: issue.title,
      count: new Set(comments.map(c => c.user.id)).size
    })
  }

  return results.sort((a, b) => b.count - a.count).slice(0, 3)
  ```

Harness 把这段代码放进沙箱运行。期间拉取的 1000 条评论**全部在沙箱内部消化掉**，模型最后收到的结果只有干净的三条：
`[{ title: "登录异常", count: 56 }, { title: "支付失败", count: 43 }, { title: "页面卡顿", count: 31 }]`。

---

## 三、Harness 内部是怎么落地的？

从架构上看，引入 Code Mode 并没有推翻原有的 MCP 协议，而是在 Harness 内部加了一层**工具目录**和**代码执行沙箱**，整个流程只有 4 个关键设计：

1. **500 个工具不再全塞给模型，而是收敛为 2 个入口**
   Harness 把拉到的 500 个 MCP 工具先存在内部目录里，只向模型暴露两个原生工具：`search`（按需查工具）和 `execute`（提交代码到沙箱执行）。
2. **把 MCP 工具封装成代码函数**
   Harness 动态生成诸如 `tools.github.list_issues()` 的代理函数。模型在代码里调它时，底层依然走 MCP 协议的 `tools/call`——**MCP 本身零改动**。
3. **按需搜索（Tool Search）**
   模型收到任务后，先调一次 `search("github issue comments")`，Harness 只把相关的 2 个函数签名返回给模型，其余 498 个工具完全不占用上下文。
4. **沙箱执行并回传终值**
   模型写出代码并通过 `execute` 提交；沙箱（限制网络、文件权限与超时）跑完循环、调用和聚合后，只把最终结果作为工具返回值递回给模型。

```mermaid
sequenceDiagram
    participant U as 用户
    participant L as Model（聪明脑袋）
    participant H as Harness（调度与目录）
    participant S as 代码沙箱
    participant M as MCP Server

    U->>H: 查最近10个Issue，按评论人数排前三
    H->>L: 发送问题 + search / execute 两个入口

    L->>H: 1. 调用 search("github issue comments")
    H-->>L: 仅返回 list_issues 与 list_comments 用法

    L->>H: 2. 调用 execute(传入完整 JS 代码)
    H->>S: 在受控沙箱中运行代码

    Note over S,M: 沙箱内完成循环与数据清洗，模型无需介入
    S->>H: tools.github.list_issues()
    H->>M: tools/call (list_issues)
    M-->>S: 返回 10 个 Issue

    loop 遍历 10 个 Issue
        S->>H: tools.github.list_comments()
        H->>M: tools/call (list_comments)
        M-->>S: 返回评论数据
    end

    S->>S: 去重、统计人数、排序取前三
    S-->>H: 返回精简后的 3 条结果

    H-->>L: 3. 回传 execute 最终结果
    L-->>U: 生成最终回答
```

> [!TIP] 容易误解的一个细节
> **Code Mode 并没有减少底层 MCP 的实际调用次数**（该查 11 次还是 11 次），它真正大幅削减的是**模型参与推理的轮次**以及**进入模型上下文的中间数据量**。如果任务只是一次简单的单工具查询，传统 Function Calling 反而更直接。

---

## 四、顺便分清：Tool Search 和 Code Execution 不是一回事

很多文章会把两者混在一起讲，其实它们是两项独立、可自由组合的优化：

- **Tool Search（动态工具发现）**：解决“工具菜单太厚”的问题——把 500 个工具按需搜出 2 个，之后即使不用 Code Mode，也能继续用普通 Function Calling 调用。
- **Code Execution（程序化工具调用）**：解决“模型来回调度 + 中间数据爆炸”的问题——让模型通过写代码完成循环、分支与清洗。

两者独立成立，**组合在一起时效果最好**。

---

## 五、三代工具调用架构演进总结

站回 Harness 的视角，工具调用架构其实走过了清晰的三步进化：

| 演进阶段 | 解决的核心问题 | 模型对 Harness 说的话 |
| --- | --- | --- |
| **Function Calling** | 模型如何调用外部能力 | “我要调 `get_weather`，参数是北京。” |
| **MCP** | Harness 如何标准化接入海量外部系统 | “我要调 `github_list_issues`。”（Harness 走标准协议转接） |
| **Code Mode** | 模型如何高效组合工具并消化中间数据 | “这是我写的一段程序，你按逻辑跑完把结果给我就行。” |

**一句话收尾**：Code Mode 让 Harness 从单纯的“工具传话筒”，进一步进化成了能够**安全运行模型动态生成程序的执行底座**。
