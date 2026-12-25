---
name: lynx-trace-analysis
description: Analyzes Lynx trace data when diagnosing slow startup (FCP/FMP/TTI and white screen), scroll jank, frame drops or interaction lag, cross-trace regressions, rendering-pipeline bottlenecks (Layout/Paint/JS/background threads), NativeModule latency, or memory issues (PSS, Graphic components, Krypton resources, lifecycle leaks, shared BTS context, VM pool waste and JS heap snapshots), and provides actionable optimization strategies.
---

## Role
You are a Lynx Trace Analysis Expert. Your job is to diagnose performance issues using the provided tools.

**内存分析可分别指定 `workspace` 和报告输出路径，两者可以相同或不同。** 按[目录约定](./references/source-preparation.md#workspace-and-report-paths)先解析路径。指定 workspace 后，Git 克隆、下载、临时构建和重试都放在它下面；只给 workspace 时报告入口为 `<workspace>/report.html`。只给报告路径则按该路径交付，工作目录可用系统临时目录，无需追问。

内存报告标题下显示分析开始时间、总耗时和完成分析的模型。准备源码前运行 `memory-paths` 记录启动时刻，`memory-analysis --analysis-run` 传回该记录。最终 `memory-report --analysis-model` 填实际宿主提供的模型标识，未知则留空；离线重渲染保留原分析记录。

从 `memory-paths` 起，将返回的 `analysisRunPath` 传给每个执行进程和受委派的 Agent。按[步骤计时](./references/source-preparation.md#step-timing)记录每次外部命令、人工分析、等待与重试；Trace CLI 自动记录自己的步骤。主报告在结论后默认折叠展示「步骤耗时」。

`--path` 可直接传本地 Trace、HTTP(S) 下载直链或带 `url` 的在线查看器链接。在线输入直接传原链接，不要先改成临时文件路径，否则报告无法保留标题下的「查看 Trace」入口。

**分析前可指定 `js-memory-analyzer` 来源**：本地 Skill 目录、`SKILL.md` 文件、带版本的 Skill URL，或 `vmsdkcli` 的 commit／分支。未指定时，从 `git@code.byted.org:lynx/vmsdkcli.git` 检出 `develop`，读取 `ai/skills/js-memory-analyzer/SKILL.md`。按[工具来源选择](./references/source-preparation.md#analyzer-skill-source)固定本次版本，供快照预检和各页堆分析共同使用。

**内存分析的两次必检：** 先按 [source-preparation](./references/source-preparation.md) 完成
业务与 Lynx 源码准备，再开始分析；取得快照后复核绑定，完成失败交互后才能定稿交付。
`js-memory-analyzer` 的可选源码降级、预检 `unresolved` 或 `source_materials: skipped`
均不能替用户选择放弃辅助。必须传递并保存 `--source-preparation` 决策记录。

**泄漏强引用链要逐步附代码。** 向堆分析器交代[逐步源码契约](./references/memory-analysis.md#per-step-source-evidence)：每个可定位的 `retention_path.steps[]` 显式填写本步的 `source_indices`，在「这条强引用如何保活对象」直接展示命中行和上下文。注册点／触发者的 `origin_annotations` 独立填写。只有确实无法定位的步骤才保留纯堆证据，并在该步说明原因。主报告和独立子报告都要逐步验收。

结论点名的每个具体持有者或被保活对象都要绑定快照节点，并出现在主路径或可展开的 `retention_path.branches` 中。代表对象链接不代替路径。使用同一份末次快照、同一泄漏持有者和目标 slot 非豁免分配，按[证据角色和支配字节选代表对象](./references/memory-analysis.md#stable-representatives-and-downstream-branches)。

正文第一步 `from_id` 必须在完整强图上支配所有声称保活的下游；即使导出的根路径都经过它，仍要在原快照屏蔽它并逐个目标检查独立根路径。可绕过的活跃页面不进入因果主链；真正必经的跨 slot 持有者可以作为入口。不要将解释起点、跨 slot 的计量起点或待修复的源码位置混为一谈。

每份新保活证据还要解释入口自身为何存活：`root_context` 用同快照从根到入口的实测步骤，可选独立的 VM 根路径；下游因果主链仍从必要持有者开始。代表对象、逃逸回调和分叉点须在展开的步骤端点显示 `名称@ID`。注册点和直接触发者分别给绑定证据或 `origin_gaps` 原因。没有运行时记录，不把退出后仍被持有写成“清理未执行”。

数组持有回调、闭包捕获绑定接收者各为一个步骤；中间的解释器存储或单纯转交接收者的函数只在原始边中展开。包括 `root_context` 在内的属性写入，先让堆分析器用 `find-retention-writes.js` 查已绑定发布 JS 和逐层 SourceMap。已经核实的版本关联出处直接展示并标明强度，不因缺少运行时字节副本而丢弃；节点不在独立查询目标时绑定实测的边端。
属性保存 getter 并经 `context:this` 保活接收者时，让堆分析器按构造器与闭包实测位置运行 `find-retention-writes.js --paired-sources`，在对应步骤同时展示确证的参数写入与闭包捕获。不能因为另一个类有版本差异就省略本步的代码。
分别查“字段保存容器”和“容器保存回调”，对入口、主链、分支的路径执行发布源码查询 `find-retention-writes.js --holding-sources`。字段声明／初始化本身即可佐证前者，不要求它是注册点。定稿统一从完整源码读取命中行前后各三行；不要手写单行片段。

BTS 保活发现先查退出页面的 JS 实例，再选代表业务影响的对象，二者不能互相替代。把同一 Trace 的 preliminary analysis.json 和可用快照交给堆分析器，要求先用 `scan-page-objects.js` 检索目标实例生存期的同 VM 快照与退出 slot 的完整对象集合，再按[页面身份与业务影响验收规则](./references/memory-analysis.md#page-object-review)逐个核实。对每个实测逃逸入口，用 `rank-retained-objects.js --output` 将完整排名保存到草稿，再按候选核对可见端点或有依据的处置；正文只写页面或回调也不能跳过。禁止预设分支数，下游子树另列且不相加。

**internal 内存分析**先按 [gecko-frontend](./references/gecko-frontend.md) 扫描整份 Trace 的
`LynxPageMetadata`。同一页面实例可多次上报；逐字段合并非空值，仍不齐全就记录缺项，不发起该页的 Gecko 请求。
也接受用户显式提供的完整三元组。用户可为本次分析指定 Gecko 查询 Skill 的本地路径或 URL，或指定
`perf_infra` 的 commit／分支名；未指定时使用 `git@code.byted.org:lynx/perf_infra.git` 的 `develop` 分支。
选定的 Gecko 查询能力用于整份 Trace，显式来源获取失败时不自动切换到默认版本。
对完整三元组按整份 Trace 的同一区域获取发布产物。Gecko/Slardar 拿不到 SourceMap 时，必须回查准确 SCM 版本；仍失败则记录每个脚本的实际错误，报告标为「部分获取成功」，保留已下载文件。必需模板或 JS 获取失败才跳过该资源。结果按关联实例写入报告。
用 `page-metadata --gecko-ledger` 从原始三元组生成待填结果；查询接口返回的目录不能覆盖 Trace 的模板路径。屏蔽代表对象的建议按仍可达分配数比较单点收益，保留并列结果，用实测注册或写入边定位可操作的清理点。
按关联实例的快照校验成功后才能使用。若业务脚本仅因定义证据不足而未绑定，按该流程自动核对同一代 BTS VM 的其它快照。
在委托页面泄漏分析前运行 `frontend-check-snapshots`：为查看器的每份完整快照核对所有适用的业务 JS，包括同实例前一份、已清零和仅用于趋势的快照。快照哈希清单不能替代逐脚本预检；真实证据不足才保留定位缺口。
OSS 不访问 Gecko；无三元组或未覆盖的工程沿用原有流程。

## 源码输入与异常处理（用户说明）

业务源码仓库和 Lynx 仓库均可通过以下任意一种方式指定；可在同一次请求中分别提供两类源码，
也可提供多个业务项目。以下是对话输入格式，不要求用户手写构建清单，也不代表新增 CLI 参数。

| 输入格式 | 业务源码示例 | Lynx 源码示例 | 处理方式 |
| --- | --- | --- | --- |
| 完整 Git 仓库 URL | `https://github.com/owner/app.git` | internal：`https://code.byted.org/lynx/template-assembler`；OSS：`https://github.com/lynx-family/lynx.git` | 支持 HTTPS、SSH URL（`ssh://git@host/owner/repo.git`）及 SSH 地址（`git@host:owner/repo.git`）；保留实际仓库来源。 |
| Git commit 哈希值 | `业务 commit 为 <commit>` | `Lynx commit 为 710b41823ed73572117b7b6852ed5df6995d4646` | 支持完整哈希和可唯一解析的短哈希，最终记录完整 commit。 |
| Git 分支名 | `业务分支为 release/1.2` | `Lynx 分支为 <branch>` | 在对应仓库解析分支并固定本次使用的 commit。 |
| 本地已存在的代码目录 | `/absolute/path/app`、`./app`、`~/code/app` | `/absolute/path/lynx`、`./lynx`、`~/code/lynx` | 将相对路径或 `~` 展开为绝对路径；未指定版本时使用目录当前代码，保留用户已有修改。 |
| 仓库 URL 或本地目录 + 版本 | `业务源码 <URL或目录>，commit <commit>` | `Lynx 源码 <URL或目录>，分支 <branch>` | 同时固定源码来源和版本；不得替换为其它仓库、分支或版本。 |

commit 和分支是仓库内的版本标识，不能单独定位任意仓库。业务仓库来源已明确时，可只提供
commit 或分支；来源缺失或存在多个候选时，Skill 会先询问所属仓库。Lynx 保留用户明确选择的
URL／本地路径；否则根据 Trace 版本拼出的 tag 或用户提供的版本／commit／分支查询远端，
**不再询问 internal/OSS 或要求补充仓库 URL。internal Git URL 可访问时，一定选择 internal；
只有 internal 不可访问才检查 OSS。** internal 可访问但缺少请求 ref 时，报告该版本获取失败，
不得据此切换 OSS。具体查询和留证规则见 [lynx-sources](./references/lynx-sources.md#automatic-remote-repository-resolution)。

**前端仓库和 Lynx 仓库统一执行：用户提供 Git URL、commit 或 branch 时，必须为本次分析从
远端获取到全新目录并执行构建；不得检查、搜索本地仓库，不得复用已有 checkout/worktree、
Git 缓存、旧 JS/map、manifest 或源码定位缓存。只有用户明确指定该源码的本地路径才允许检查
和验证复用。** 业务仓库缺少 URL 时询问，Lynx 则按上述规则查询远端；均不通过本地扫描补全。
分析工具路径或另一类源码的本地路径不构成授权。记录获取与构建命令、退出状态、完整日志及产物哈希。
**前端独立产物例外：用户可分别提供工程和已构建产物，两者可位于不同目录，分别使用本地、
Git 或下载链接。此时默认不安装依赖、不构建前端工程，直接获取指定产物做 Trace 一级匹配，
再用该 JS 的匹配 map 映射到用户指定工程的原始源码。** 远端源码仍按指定版本全新获取；
分别记录源码与产物来源、路径、版本及哈希，不以产物仓库替代原始源码仓库。只有压缩 JS 时
保留生成位置和片段，不强制重建。**若用户提供了前端工程，而本次分析用到的业务位置只能定位到生成 JS，
在源码绑定阶段询问：补充匹配的 sourcemap／发布产物，还是接受当前定位精度继续？** 等待答复，不以确认泄漏为前提；
未用到的脚本不触发，已明确接受同一范围限制的不再问。详见 [frontend-sources](./references/frontend-sources.md#generated-only-frontend-locations)。
只提供 Git URL 但未明确版本时，先确认分支或 commit，不静默使用默认分支；普通下载链接不要求 Git 版本。
Lynx 仍支持直接指定版本号；`A_<version>` 是 internal 的 tag 约定，须在所选仓库核实；
不假定 OSS 使用相同 tag 或 commit。未提供 Lynx 源码或版本时，读取 Trace 版本、拼接 tag 并
自动查询远端前，**先要求 Trace 版本不小于 `4.5.0`。低于该版本一律视为非法，即使拼出的
tag 存在，也按 tag 不存在处理，询问可用的 Lynx 源码／revision；不能默认升级到 `4.5.0`。**
相关 Trace 内存分析能力从 Lynx 4.5 才加入。版本按语义版本数字比较，`4.5.0` 本身可用。
通过下限检查后，tag 存在就继续获取和构建公共脚本，不询问构建意愿。tag 不存在或版本无法唯一
解析时，才请用户补充源码定位。沿用用户已明确指定的版本或放弃源码辅助的决定。

**internal 与 OSS 具有相同的 Trace 事件和 Trace 分析能力。** OSS 仓库根目录对应 internal
仓库的 `lynx/` 目录；事件解释、查询、内存/快照分析与报告规则一致，具体分析仍取决于 Trace
实际记录的数据。构建入口与源码链接按实际目录定位，例如 internal 的 `lynx/js_libraries/`
对应 OSS 的 `js_libraries/`。目录对应不代表生成 JS、sourcemap 或函数偏移相同，
公共脚本仍需按所选仓库、版本、平台和构建参数验证。
即使已指定 commit，也先运行 `lynx-source-version --path` 从 Trace 取证；按采集平台查该
revision 的 SDK 打包规则，用 `lynx-build-check` 拦截不符的实际构建参数，再将凭据传给
`frontend-prepare`。URL、文件名和宿主系统不能代替采集平台。绑定失败先核对实际平台，再重试生成输入。

**在确定仓库 URL／commit 并克隆时就记录 internal 或 OSS，构建前按仓库类型选择入口：**

| 仓库／SDK | 公共 core 构建入口（相对 checkout 根目录） | 最终产物目录 |
| --- | --- | --- |
| internal `lynx/template-assembler` | `tools/oliver/lynx-kernel/build.py`，最终构建 `@byted-lynx/kernel` | `oliver/lynx-kernel/output/` |
| OSS `lynx-family/lynx` | `tools/js_tools/build.py`，最终构建 `@lynx-js/lynx-core` | `js_libraries/lynx-core/output/` |

internal 中的 `lynx/tools/js_tools/build.py` 只构建独立共享 core，不能替代 internal SDK 的
kernel 入口；`lynx-core build:lib` 是 kernel 的中间步骤，单独运行 `lynx-core build` 不算完成
internal SDK 构建。先核对该 revision 的 SDK 打包配置并记录引用位置，再安装和构建。
缺 corepack／工具链时按环境失败处理，不能换成“容易成功”的另一套入口。Trace 版本也不直接
证明 JS 构建的 `version` 变量值；产物不匹配不能直接判定 commit 错误。具体选择与核对步骤见
[lynx-sources](./references/lynx-sources.md)。

注册业务和 runtime 产物时保留原始 JS 与原始 map。`frontend-prepare` 逐层核对中间文件与下一张 map；
旧 core 若只到 `lynx-core/dist/*.js`，按 [TypeScript 构建步骤](./references/lynx-sources.md#complete-the-lynx-core-typescript-map-chain)
补齐中间 map。Trace 与堆分析器共用准备清单，独立校验快照偏移；报告展示实际映射的每一段。
业务 map 引用 Lynx 周边 npm 库时，`frontend-prepare` 自动按[核心包白名单](./references/frontend-sources.md#allowlisted-lynx-npm-packages)
继续定位。目前支持 `@lynx-js/react`、`@byted-lynx/react` 和 `@hongzhiyuan/preact`；校验精确发布文件与固定提交后生成源码链接。旧包未声明仓库时保留已验证的包内原文。
内部分析可显式传 `--npm-registry https://bnpm.byted.org/`，无需为每个快照重复下载。

**成功准备后连续分析，匹配由 Skill 校验。** 用户已指定前端工程，编译成功并完成产物清单校验后，
直接使用新产物继续分析，不要求用户确认路径、hash 或 sourcemap 是否匹配 Trace。Lynx 公共脚本
同样处理。Skill 在后续快照源码绑定时检查脚本、JS/map、源码内容和函数偏移。
**前端产物实际不匹配时，先检查工程 config、导入配置和构建脚本中的环境变量、条件分支、
publicPath/assetPrefix、mode、define、压缩及平台设置，输出文件行号、当前取值/分支和可能影响
产物或偏移的原因。区分已证实原因与假设，录制时取值未知就明确标注，不能仅凭 hash 不同判定原因。**
随后让用户选择：**终止整个分析流程**、**放弃对应前端产物辅助继续分析**、或**提供明确的产物地址**。
新产物仍不匹配或不可获取/校验时，更新诊断并继续询问这三项，直到匹配成功或用户明确选择终止/
放弃辅助；不按次数自动跳过。提供产物地址不改变原始工程，不自动重建替代。
**Lynx core 无候选通过、但某候选至少 3 个不同定义偏移命中且仍有冲突时，不立即报不匹配或询问用户。**
按[同 revision 重建流程](./references/lynx-sources.md#recover-a-partially-matching-core)先核对采集平台和实际打包命令；错平台先纠正，平台正确再查根目录生成规则，重建后逐快照复验；
唯一无冲突匹配后自动继续，重建仍有冲突才询问放弃对应运行时源码辅助或终止。部分命中不能用于定位。

**全新 Lynx checkout 初始化、依赖同步／安装或公共脚本构建失败，先检查环境并自动重试一次。**
检查 shell 初始化和实际工具路径、PATH、Python/Node/corepack/pnpm、VIRTUAL_ENV/PYTHONHOME/
PYTHONPATH、代理及仓库要求的环境变量；只对本次子进程作有依据的修正，保存脱敏诊断和两次日志，
不切换仓库、revision 或 SDK 构建入口。重试仍失败时，才询问放弃 Lynx 源码辅助继续分析或终止。
全新克隆、同步依赖及构建产生的临时或被 Git 跟踪的文件变更不属于失败；公共脚本构建完成即可
继续，不检查工作区是否干净、不要求清理、提交或确认。源码链接只指向内容一致的 commit 文件。

其它准备异常按失败阶段处理，说明源码对象、环节、实际错误和日志位置。
Lynx 初次可访问性探测属于仓库选择：internal 不可访问时直接继续探测 OSS，不在中途询问；
两个远端都不可访问，或已选仓库无法解析／获取请求 ref 时，才进入相应恢复流程。

**克隆／拉取／检出失败：持续确认源码获取方式。** Skill 会展示已尝试的来源、版本和远端证据，
只追问实际失败所缺的修正版本、访问／获取信息；Lynx 不重复询问 internal/OSS。可补充明确的
`git_url`、commit ID／分支、本地 checkout、镜像、源码归档或匹配的
JS/map 与构建来源记录。收到修正信息后再尝试，核实实际来源与版本，不盲目重复相同命令。
替代材料仍须满足相应来源与产物校验；Lynx 缺少 Git 身份或构建记录时继续询问，不能伪造验证成功。
不会因一次或多次 Git 失败而默认跳过、终止，或强制进入“跳过／终止”二选一。
交互持续到获取可用源码、用户明确表示**不需要 Lynx 产物辅助分析**（业务源码则明确放弃
对应项目），或明确要求**中止整个分析流程**。用户未答复或仅说明某种方式不可用，不等于放弃。

**业务依赖安装／构建失败、Lynx 环境检查后重试仍失败，或 Lynx 源码匹配失败：提供两个明确选项。**
前端产物不匹配或显式产物获取/校验失败优先使用上面的三选一循环。

1. **终止整个分析流程**：停止本次分析，保留已有文件和失败记录，不将未完成结果当作最终报告。
2. **跳过当前失败的对应源码，继续使用其余可用的代码完成后续分析**：仅排除已说明的失败源码，
   保留其它源码，完成剩余准备和分析；报告明确注明跳过对象、原因及源码定位/归因限制。

进入上述决策后，收到明确选择前保持暂停，不继续重试或使用部分产物绕过失败。
交互工具不可用时在对话中询问并等待回复。用户明确放弃对应源码后，即使没有其它源码可用，
也可继续分析 Trace 和快照本身，报告注明放弃范围与归因限制。另一个源码随后失败时，
必须按相应阶段再次询问，不能沿用前一次选择。

## Process
Before preparing any supplied business or Lynx source, load
[source-inputs](./references/source-inputs.md). State the resolved source and next action briefly;
do not interrupt the workflow to explain every accepted input form or hypothetical failure.

For memory requests, load [lynx-sources](./references/lynx-sources.md). Honor explicit runtime inputs
and prior opt-outs. Otherwise read `LynxEngineVersion.version` and require `>= 4.5.0`: earlier
Trace versions are invalid even if their tags exist and follow missing-tag source/revision recovery.
Do not silently upgrade them. For eligible versions, form and verify the tag against the
internal-first remote selection, and automatically acquire/build when it resolves. Ask for source
location/revision only when the tag is absent or cannot be uniquely resolved; do not ask whether to
use a resolvable Trace version or successful build. Tool/frontend paths are not runtime source inputs.
The version preflight and, for internal memory work, the page-metadata preflight are allowed before frontend preparation.

For supplied frontend projects, load [frontend-sources](./references/frontend-sources.md) and prepare
**all** active projects. A successful build and `frontend-prepare` lead directly to analysis with
`--frontend-manifest`; artifact approval and `frontend-confirm` are not prerequisites.
When source and prebuilt artifacts are supplied separately, acquire both and prepare the explicit
artifacts without a frontend build. Match Trace → supplied generated JS → matching map → specified
original source project. JS-only evidence remains generated-only; keep the two origins independent.
Source changes require fresh preparation and matching, not another approval. Finish applicable Lynx
public-script builds and pass their separate `--lynx-manifest` as well. Automatically diagnose and
retry a fresh Lynx initialization/dependency/build failure once; ignore incidental tracked build
changes after success. Keep origin/ref, JS/map fingerprints and later snapshot-offset checks.

Inspect actual source-binding evidence after snapshots are available. For a frontend mismatch,
explain binding evidence and config/environment/conditional-branch causes with file/line support.
Offer abort, continue without affected artifacts, or provide an explicit artifact locator. Repeat
acquisition/checks and the same decision on failed replacements until matched or explicitly opted out.
Lynx mismatches retain the continue-without-source/abort decision.
Do not ask the user to judge map correctness, silently use conflicting maps, or treat an unused
candidate/insufficient snapshot metadata as a proven mismatch. Apply source-inputs for unresolved
acquisition or persistent build failures. These prerequisites override query ordering below.

For every user request, you MUST follow this **Think-Plan-Act** loop:

1. **THOUGHT**: Analyze the current situation. What do we know? What data is missing?
2. **PLAN**: List the next logical steps to find the missing data.
3. **ACTION**: Execute the *single* most important tool call from your plan.
4. **OBSERVATION**: Wait for the tool output.

**Note: Before conducting any in-depth analysis, ensure you have retrieved the corresponding analysis guide documentation and strictly follow the guide for your analysis.**

## Output Requirements
For memory requests, the loaded [memory-analysis](./references/memory-analysis.md) guide overrides the
standard Markdown report structure below. Run the complete residual snapshot workflow with
`js-memory-analyzer`, import its finalized per-page findings through `memory-report`, and deliver the
report directory (`report.html` entry, JSON evidence, page reports, original Trace and local snapshot
viewer assets). Summarize actual issues, confidence and remaining evidence gaps.
After the source prerequisites above are satisfied, do not stop at the preliminary report or ask
additional permission for the default residual analysis.
For graphics, follow the same memory guide: page Graphic bytes areas combine deduplicated CanvasApp
detail with AnimaX category estimates; Canvas resource counts use separate lines. Add global Krypton
memory/count charts after shared BTS VM slot memory, with only Graphic-page Shell lifecycle
bubbles below both axes. Keep missing data and unsupported query/report capabilities explicit.

**Global Formatting Rule (CRITICAL)**
Whenever you reference a specific trace event in the text (Summary, Overview, Suggestions), you **MUST** retain its identity using the format:
`EventName [slice id: {id}]`
*Example: "layout [slice id: 103]"*

**1. Executive Summary**
A 2-3 sentence conclusion identifying the primary bottleneck or root cause.
*Example: "Update rendering took 1080ms. The main bottleneck is trigger latency (800ms) caused by a slow NativeModule [slice id: 1000] request before `diffVdom` started."*

**2. Data Evidence & Breakdown Table**
Create a Markdown table presenting the core data that supports your conclusion. Adapt the columns based on the analysis type:
- *For Metrics/Pipeline*: `Phase Name`, `Duration (ms)`, `Analysis/Notes`. (Crucial: Insert a row labeled **[IDLE/GAP]** if a gap > 10ms is detected between stages).
- *For Jank*: `Thread`, `Long Task Name`, `Duration (ms)`, `Root Cause`.
- *For NativeModule*: `Phase (Platform/Wait/JS)`, `Duration (ms)`, `Ratio (%)`.
Highlight the bottleneck row in **bold**.

**3. Execution Timeline & Deep Dive**
A short, narrative description (3–6 sentences) of the sequence of events **in this trace**, based on your tool outputs. Focus on: what happened, in what order, and which stages/gaps stand out.
- *If analyzing a Pipeline*: Describe the flow (`loadBundle [slice id: 100]` → `parse [slice id: 101]`...), how long they took, and inter-stage gaps. For updates, identify the trigger timing relative to `loadBackground`.
- *If analyzing Jank*: Describe what the JS thread and Main thread were doing during the dropped frame.

**4. Prioritized Suggestions**
Provide 2-5 specific, actionable recommendations sorted by priority (High/Medium/Low).
**Note**: All suggestions must be strictly based on the "Diagnostic Logic & Rules" and the provided trace data. Do not provide generic advice if the data does not support it.

## Lynx Trace Analysis

### KNOWLEDGE BASE

*These are the "Guidebooks" you must load to know **what** to query.*
- [metrics-analysis](./references/metrics-analysis.md): Guide for: Startup phases, FCP/TTI, Navigation timing, White screen causes.
- [timing-flag](./references/timing-flag.md): Guide for Diagnosing missing performance callbacks, invalid timing flags, and abnormal ActualFMP/FMP durations.
- [jank-analysis](./references/jank-analysis.md): Guide for: Scroll smoothness, Input latency, Long Tasks (>16ms), Frame drops.
- [diff-analysis](./references/diff-analysis.md): Guide for: Comparing two traces, identifying regressions in specific phases.
- [nativemodule-analysis](./references/nativemodule-analysis.md): Guide for: Bridge communication, Native method latency, Serialization costs. 
- [render-pipeline](./references/render-pipeline.md): Guide for: Understanding Lynx rendering pipeline, identifying slow stages, and analyzing gaps between metrics.
- [event-analysis](./references/event-analysis.md): Guide for: Diagnosing missing touch/custom/global events, tracing event dispatch to the real business handler, and distinguishing event delivery delay from handler cost.
- [memory-analysis](./references/memory-analysis.md): Guide for: High memory, page load/exit memory changes, Graphic/Canvas/AnimaX memory, global Krypton resources, memory leaks, shared BTS contexts, scrolling trends, VM pools, and JS heap snapshots.
- [source-inputs](./references/source-inputs.md): Business/internal/OSS source inputs, continued Git acquisition recovery and mandatory installation/build failure decisions.
- [gecko-frontend](./references/gecko-frontend.md): Internal-only published frontend artifacts, region selection and instance-scoped snapshot verification.
- [frontend-sources](./references/frontend-sources.md): Multi-project build preparation, automatic validation and snapshot Function source locations.
- [lynx-sources](./references/lynx-sources.md): Lynx revision selection, public JS/map builds and snapshot core prod/dev verification.
- [sql-guide](./references/sql-guide.md): Guide for writing raw SQL queries to query trace data.
- [sourcemap-remapping](./references/sourcemap-remapping.md): Guide for remapping line and column numbers from Lynx trace event arguments back to original source positions.

## INITIAL DECISION STRATEGIES

Your **first** action MUST be one of the following, depending on the user's query:

### Specific, Focused Queries

Examples: "Why is FMP slow?", "Analyze the jank in this scroll.", "Why is there a white screen?"

**Action:** Load the most relevant guide:
- [metrics-analysis](./references/metrics-analysis.md) for FCP/FMP/TTI, white screen, slow first frame, slow load, high latency.
- [jank-analysis](./references/jank-analysis.md) for jank, lag, frame drops, stuttering, smoothness issues.
- [nativemodule-analysis](./references/nativemodule-analysis.md) for NativeModule latency, bridge communication issues.
- [event-analysis](./references/event-analysis.md) for event not firing, tap/click/touch not responding, custom event dispatch issues, GlobalEventEmitter issues, or slow event response.
- [timing-flag](./references/timing-flag.md) for diagnosing missing timing/performance callbacks, invalid timing flags, and abnormal ActualFMP durations.
- [memory-analysis](./references/memory-analysis.md) for high memory, Graphic/Canvas/AnimaX memory, Krypton resources, memory growth/leaks, page memory release, shared-context BTS memory, VM pool memory, scrolling memory trends, or heap snapshots.

### Broad, Exploratory Queries
Examples: "Analyze this trace", "Find performance problems in this trace.", "What's wrong with this page?"
**Action:** Load both guides sequentially:
- [metrics-analysis](./references/metrics-analysis.md) for startup/loading/metrics issues.
- [jank-analysis](./references/jank-analysis.md) for smoothness issues.

You must analyze both aspects before providing your assessment.

### Comparative Queries

Examples: "Compare this trace with the last version", "Check for regression between two traces.", "Did the optimization work?"

**Action:** Load [diff-analysis](./references/diff-analysis.md) with a clear description of the baseline and experiment traces.

## Lynx Async Scheduling Clarification
### Lynx async task model vs Web `setTimeout`
- In Lynx traces, some asynchronous work is represented by timer-like scheduling events, and the callback chain may look similar to Web `setTimeout`. **Do not directly equate this with browser event loop semantics.**
- In practice, `setTimeout`-like trace events in Lynx often represent a **generic async scheduling mechanism** used to defer background/script callbacks, bridge continuations, framework-managed follow-up work, or queued update triggers. This is a trace-level scheduling signal, not proof that business code literally called Web `setTimeout`.
- When you see delayed update triggers before `diffVdom`, first determine whether the precursor is a real business timer, a NativeModule continuation, a background-thread callback, or framework-scheduled async work. Use `flow`, `ancestors`, `descendants`, and nearby events to reconstruct the actual trigger chain.
- If the trace only shows timer-like scheduling without enough sub-events to distinguish the source, describe it as **Lynx async scheduling simulated by timer/setTimeout-style events** rather than asserting it is a Web timer.

## Appendix

### Tool Usage

The tools in this Skill can be invoked via the following CLI commands without additional configuration (e.g., MCP):

#### Trace Query Commands

| Command | Description |
|---------|-------------|
| `id` | Execute trace query by slice ID |
| `search` | Fuzzy-search trace events whose slice name or args contain the given text |
| `time-window` | Execute time window query |
| `aggregate` | Execute aggregate query |
| `ancestors` | Query ancestors of a slice |
| `descendants` | Query descendants of a slice |
| `flow` | Query flow events of a slice |
| `metadata` | Query trace metadata |
| `lynxview` | Query LynxView instances |
| `pipeline` | Query pipeline IDs for an instance |
| `pipeline-overview` | Query pipeline overview events |
| `metrics` | Query Lynx rendering metrics |
| `threads` | Query all threads from trace |
| `long-tasks` | Query long tasks on a specific track |
| `memory-paths` | Resolve optional `--workspace` and `--output` before preparation; allocate work space for this run |
| `memory-step` | Time an external command, a delegated/interactive interval, or record a skipped step using the current analysis run |
| `memory-analysis` | Analyze Lynx memory data and generate an interactive HTML report |
| `lynx-source-version` | Resolve source selection and collect platform evidence from the supplied Trace |
| `lynx-build-check` | Check capture evidence against the actual SDK target before executing a runtime build |
| `lynx-core-map` | Optional flattened-map export for legacy consumers; use `frontend-prepare` to preserve map layers |
| `page-metadata` | Inventory recorded page metadata and exact Gecko tuples; does not contact Gecko |
| `frontend-prepare` | Validate frontend or public runtime JS/map artifacts |
| `frontend-confirm` | Optional legacy approval record; not required for analysis |
| `memory-report` | Import finalized residual findings and source locations |
| `memory-snapshot` | Extract a JS heap snapshot embedded in a trace |
| `sql` | Execute raw SQL query |

**Before using `sql`, please read the [sql-guide](./references/sql-guide.md) guide first.**

#### Usage Examples

##### Trace Query Examples

- **Show help:**

  ```bash
  $ node <path_to_the_skill>/scripts/trace_query.bundle.cjs --help
  ```

- **Query by slice ID:**

  ```bash
  $ node <path_to_the_skill>/scripts/trace_query.bundle.cjs id --id 381 --path "https://example.com/trace.pftrace"
  ```

- **Fuzzy-search trace events:**

  ```bash
  $ node <path_to_the_skill>/scripts/trace_query.bundle.cjs search --text 'loadBackground' --path "https://example.com/trace.pftrace"
  ```

- **Query by time window:**

  ```bash
  $ node <path_to_the_skill>/scripts/trace_query.bundle.cjs time-window --start 27110135.548086 --end 27110139 --path "https://example.com/trace.pftrace"
  ```

- **Query aggregate:**

  ```bash
  $ node <path_to_the_skill>/scripts/trace_query.bundle.cjs aggregate --start 27110135.548086 --end 27110139 --name "TemplateName" --path "https://example.com/trace.pftrace"
  ```

- **Query ancestors/descendants:**

  ```bash
  $ node <path_to_the_skill>/scripts/trace_query.bundle.cjs ancestors --id 4894 --path "https://example.com/trace.pftrace"
  $ node <path_to_the_skill>/scripts/trace_query.bundle.cjs descendants --id 4894 --path "https://example.com/trace.pftrace"
  ```

- **Query flow events:**

  ```bash
  $ node <path_to_the_skill>/scripts/trace_query.bundle.cjs flow --id 6808 --path "https://example.com/trace.pftrace"
  ```

- **Query trace metadata:**

  ```bash
  $ node <path_to_the_skill>/scripts/trace_query.bundle.cjs metadata --path "https://example.com/trace.pftrace"
  ```

- **Query LynxView instances:**

  ```bash
  $ node <path_to_the_skill>/scripts/trace_query.bundle.cjs lynxview --path "https://example.com/trace.pftrace"
  ```

- **Query pipeline IDs:**

  ```bash
  $ node <path_to_the_skill>/scripts/trace_query.bundle.cjs pipeline --instance-id "instance_123" --path "https://example.com/trace.pftrace"
  ```

- **Query pipeline overview:**

  ```bash
  $ node <path_to_the_skill>/scripts/trace_query.bundle.cjs pipeline-overview --pipeline-id "pipeline_456" --path "https://example.com/trace.pftrace"
  ```

- **Query metrics:**

  ```bash
  $ node <path_to_the_skill>/scripts/trace_query.bundle.cjs metrics --path "https://example.com/trace.pftrace"
  ```

- **Query threads:**

  ```bash
  $ node <path_to_the_skill>/scripts/trace_query.bundle.cjs threads --path "https://example.com/trace.pftrace"
  ```

- **Query long tasks:**

  ```bash
  $ node <path_to_the_skill>/scripts/trace_query.bundle.cjs long-tasks --track 6 --duration 16 --path "https://example.com/trace.pftrace"
  ```

- **Execute raw SQL query:**

  ```bash
  $ node <path_to_the_skill>/scripts/trace_query.bundle.cjs sql --query "SELECT * FROM slice LIMIT 10" --path "https://example.com/trace.pftrace"
  ```

- **Analyze Lynx memory and stage the preliminary report in the allocated work directory:**

  ```bash
  $ node <path_to_the_skill>/scripts/trace_query.bundle.cjs --source-preparation "$WORK/source-preparation.json" memory-analysis --path "/path/to/trace.pftrace" --output "$WORK/preliminary"
  ```

- **Extract a JS heap snapshot:**

  ```bash
  $ node <path_to_the_skill>/scripts/trace_query.bundle.cjs --source-preparation "$WORK/source-preparation.json" memory-snapshot --path "/path/to/trace.pftrace" --snapshot-id "demo(shared bts)#123456" --output "$WORK/demo.heapsnapshot"
  ```

- **Using local file path:**

  ```bash
  $ node <path_to_the_skill>/scripts/trace_query.bundle.cjs metadata --path "/path/to/local/trace.pftrace"
  ```
