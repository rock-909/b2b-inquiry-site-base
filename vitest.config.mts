import { resolve } from "path";
import { configDefaults, defineConfig } from "vitest/config";

const debugTestOutput = process.env.VITEST_DEBUG_OUTPUT === "true";

const SHARED_EXCLUDE = [
  ...configDefaults.exclude,
  "tests/e2e/**",
  // gitignored 产物目录，可能留有整份仓库副本
  "reports/**",
  "**/{fixtures,__fixtures__}/**",
  "**/setup.{js,jsx,ts,tsx}",
  "**/test-utils.{js,jsx,ts,tsx}",
];

const DOM_TEST_PATTERNS = [
  "**/*.{test,spec}.tsx",
  "src/components/seo/__tests__/json-ld-script.test.ts",
  "src/lib/__tests__/utm.test.ts",
  "src/lib/cookie-consent/__tests__/*.test.ts",
];

const INTEGRATION_TEST =
  "tests/integration/api/lead-pipeline-in-process.test.ts";

export default defineConfig({
  test: {
    // 全局设置
    globals: true,

    // 单元测试按是否依赖浏览器 DOM 拆分为 unit-node 与 unit-dom；
    // Node 集成不继承浏览器/env 桩；三个项目仍由默认 pnpm test 一起执行。
    projects: [
      {
        extends: true,
        test: {
          name: "unit-node",
          environment: "node",
          pool: "forks",
          isolate: true,
          setupFiles: ["./src/test/setup.node.ts"],
          exclude: [...SHARED_EXCLUDE, INTEGRATION_TEST, ...DOM_TEST_PATTERNS],
        },
      },
      {
        extends: true,
        test: {
          name: "unit-dom",
          environment: "jsdom",
          pool: "vmForks",
          isolate: true,
          environmentOptions: {
            jsdom: { url: "http://localhost:3000", pretendToBeVisual: true },
          },
          include: DOM_TEST_PATTERNS,
          setupFiles: ["./src/test/setup.ts"],
          exclude: [...SHARED_EXCLUDE, INTEGRATION_TEST],
        },
      },
      {
        extends: true,
        test: {
          name: "inquiry-integration",
          environment: "node",
          include: [INTEGRATION_TEST],
          setupFiles: [
            "./src/test/setup.console.ts",
            "./tests/integration/setup.ts",
          ],
          restoreMocks: true,
          unstubEnvs: true,
          unstubGlobals: true,
        },
      },
    ],

    // 使用 Vitest 默认 test/spec discovery，只排除非 Vitest 输入。
    exclude: SHARED_EXCLUDE,

    // 测试超时设置 - 适应 CI 环境
    testTimeout: 12000, // 从 8000ms 增加到 12000ms，适应 CI 环境资源限制
    hookTimeout: 6000, // 从 4000ms 增加到 6000ms

    // 添加测试重试机制 - 仅用于已知 flaky 测试，应在具体测试上使用 test.retry()
    // retry: 2, // 已移除全局 retry，遇到 flaky 测试应修复根因或局部声明

    // 报告器配置
    reporters: debugTestOutput ? ["verbose"] : ["default"],

    // 环境变量
    env: {
      NODE_ENV: "test",
    },

    // 性能配置 - 增强缓存和性能监控
    logHeapUsage: debugTestOutput,

    // 依赖优化 - 提高模块解析性能
    deps: {
      optimizer: {
        client: {
          enabled: true, // 启用Web依赖优化
        },
        ssr: {
          enabled: true, // 启用SSR依赖优化
        },
      },
    },

    // 不自动打开浏览器（Vitest 默认会打开）
    open: false,
  },

  // 路径别名配置 - 统一使用单一别名符合规则要求
  resolve: {
    alias: [
      // Main path aliases
      {
        find: "@messages",
        replacement: resolve(import.meta.dirname, "./messages"),
      },
      { find: "@", replacement: resolve(import.meta.dirname, "./src") },
    ],
  },

  // 定义全局变量 - React 19 兼容性增强
  define: {
    "process.env.NODE_ENV": '"test"',
    // React 19 并发特性支持
    // React 19 兼容性：在模块加载前预设全局变量
    "globalThis.IS_REACT_ACT_ENVIRONMENT": "true",
    // 确保 React DOM 能够正确初始化
  },
});
