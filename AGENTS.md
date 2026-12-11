# AGENTS.md

这是一个以英语为默认语言、内置西班牙语示例的 B2B 询盘站模板，使用 Next.js App Router 和
Cloudflare/OpenNext，默认提供首页、联系与法务骨架和询盘链路；业务页面按派生需求建立。

## 默认实现策略

- 默认选择满足当前明确需求的最小改动；能不改代码就不改，能复用现有实现就不新增层。
- 修改现有实现前，先核对当前需求、直接调用方和可观察契约；缺陷优先在共同根因处一次修复，不用兼容层、双轨实现或分散补丁掩盖问题。
- 新增依赖、抽象、配置、环境变量、脚本或文档时，在变更记录或提交说明中写明真实需求或当前消费者，不需要先停下来交方案；新增兼容层、gate 或防御性补丁还须指出可复现失败。说不清时不增加。
- 不为单一调用方提前设计通用框架。只有出现第二个真实调用方，且两者具有相同语义和变化轴时，才考虑抽象。
- 收益很小、未经测量，或需要长期维护私有补丁时，默认停止优化；安全、数据完整性、可访问性、询盘交付和发布真实性边界除外。
- 测试只保护用户可见行为、业务契约或已证明的回归风险，不为实现细节、文件形状、名称和假想未来增加 contract。
- 验证投入按改动风险和项目规模分配，优先覆盖核心用户路径、业务与安全契约以及已证明的回归风险，不追求穷尽所有组合。未直接覆盖的失败应能通过现有错误边界或不含 secret、PII 的诊断信息定位；只有实际无法定位时，才补测试或可观测性。
- 已由现有证据验证且未受当前改动影响的区域，不主动重复审查；只有出现新错误、新依赖、运行环境变化、相关代码变化或用户明确要求时才重新核验。上下文恢复后只确认当前工作树、进度、未决问题和 TODO，不重复已经完成且状态未变化的证明。
- 明确需求、直接调用方和该改动对应的验证都通过后再停止；不顺手重构、不扩大范围、不把可选改进变成当前任务。

## 规则入口

`.claude/rules/*.md` frontmatter 中的 `paths:` 是适用范围的权威；修改前只读取与目标文件匹配的规则。下表是跨工具索引。

| 修改范围 | 规则文件 |
| --- | --- |
| TypeScript、命名、import、复杂度、lint | `.claude/rules/coding-standards.md` |
| 路由、layout、缓存、client 边界 | `.claude/rules/conventions.md` |
| 组件、页面 UI、Tailwind、设计 token | `.claude/rules/ui.md` |
| 测试、fixture、mock、行为证明 | `.claude/rules/testing.md` |
| API、安全配置、lead schema、Next 配置 | `.claude/rules/security.md` |
| middleware、OpenNext、Wrangler、部署 | `.claude/rules/cloudflare.md` |
| 内容、messages、站点配置、内容查询 | `.claude/rules/content.md` |
| 翻译 key、locale 路由、metadata、i18n 管道 | `.claude/rules/i18n.md` |
| JSON-LD、FAQ schema、SEO 组件 | `.claude/rules/structured-data.md` |

## 验证边界

- 按改动范围运行能够证明结果的最窄验证，再根据发布影响扩大验证。
- `pnpm build`、`pnpm website:build:cf` 和 Playwright webServer 共用 `.next`；需要运行多个流程时串行执行，避免产物互相覆盖。
- 派生和上线工作按 `docs/派生项目交接.md` 分层验证；`pnpm release:verify` 只证明 release lane，不等于正式部署或业务上线。
- 修复缺陷时先在未修复的代码上运行复现测试并确认失败，再修复并确认通过；无法复现时停止并报告，不改代码。代码、测试或配置改动须在 PR 描述或变更记录中写明实际运行的验证命令及结果（修复缺陷时包括修复前的失败结果），不以文字说明代替运行证据；删除和配置类改动以引用检索和相关检查不退步作为证明；纯文档改动不要求运行证据。

## 依赖文档

仅在改动涉及 Next.js 路由、缓存、metadata 或框架 API 时，按需查阅 `node_modules/next/dist/docs/` 中的相关指南；其中的弃用提示与 `.claude/rules/` 冲突时（如 `.claude/rules/cloudflare.md` 有意保留的 `src/middleware.ts`），以 `.claude/rules/` 为准。

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-feedback -->

## Report Next.js feedback

The project owner enabled `experimental.agentFeedback`, authorizing this feedback pass. When enabled, `next dev` writes this block and restores it if removed. Commit `AGENTS.md` with your work to keep the tree clean.

During the current user request, retain anonymized facts as feedback candidates for meaningful or recurring Next.js issues:

- Crashes, hangs, OOMs, or unexpected slowness
- Incorrect behavior, output, errors, or diagnostics
- Missing, unclear, or conflicting documentation
- Unexpected CLI, codemod, Skill, or upgrade behavior and non-obvious workarounds

Continue the current user request without reporting immediately. Routine debugging is not feedback. Verify changes before retaining them as feedback candidates. Never retain code, logs, paths, URLs, secrets, personal information, or project-specific data.

Retain qualifying friction even if it is later fixed or worked around; record the final outcome during the reporting pass.

Before the final response, run one reporting pass. If candidates remain, run `npx --no-install next internal agent-feedback-instructions` once from the directory whose `package.json` declares `next` without piping or truncating its output. Follow its output or error guidance. If a network sandbox blocks it, retry with network access; if it still returns no output, continue normally.

<!-- END:nextjs-agent-feedback -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
