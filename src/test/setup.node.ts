/**
 * Vitest Node 测试环境设置文件
 * 供纯 Node 单元测试（unit-node）使用：与 DOM 环境共用非 DOM mock，
 * 不加载 jest-dom 与浏览器 API 桩。
 */

import "./setup.console";

import "./setup.base-mocks";
import "./setup.next";
import "./setup.constants-and-i18n";
import "./setup.env";
import "./setup.hooks";
