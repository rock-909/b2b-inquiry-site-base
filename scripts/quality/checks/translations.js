const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const ROOT = process.cwd();
const I18N_LOCALES = require("../../../i18n-locales.config").locales;

function getMessagePath(locale) {
  return path.posix.join("messages", "base", locale, "messages.json");
}

function getMessageAbsolutePath(locale) {
  return path.join(ROOT, getMessagePath(locale));
}

function readJsonSource(filePath) {
  return fs.readFileSync(filePath, "utf8");
}

function readJson(filePath) {
  return JSON.parse(readJsonSource(filePath));
}

/** Detect duplicate object keys before JSON.parse silently drops one. */
function findDuplicateJsonObjectKeys(source) {
  const sourceFile = ts.parseJsonText("messages.json", source);
  const duplicates = [];

  function propertyName(property) {
    if (
      ts.isIdentifier(property.name) ||
      ts.isStringLiteral(property.name) ||
      ts.isNumericLiteral(property.name)
    ) {
      return property.name.text;
    }

    return property.name.getText(sourceFile).replace(/^"|"$/gu, "");
  }

  function walk(node, pathPrefix) {
    if (ts.isObjectLiteralExpression(node)) {
      const seenKeys = new Set();

      for (const property of node.properties) {
        if (!ts.isPropertyAssignment(property)) continue;

        const key = propertyName(property);
        const keyPath = pathPrefix === "" ? key : `${pathPrefix}.${key}`;

        if (seenKeys.has(key)) {
          const { line } = sourceFile.getLineAndCharacterOfPosition(
            property.getStart(sourceFile),
          );
          duplicates.push({ key, line: line + 1, path: keyPath });
        } else {
          seenKeys.add(key);
        }

        walk(property.initializer, keyPath);
      }
      return;
    }

    if (ts.isArrayLiteralExpression(node)) {
      node.elements.forEach((element, index) => {
        walk(
          element,
          pathPrefix === "" ? `[${index}]` : `${pathPrefix}[${index}]`,
        );
      });
    }
  }

  const statement = sourceFile.statements[0];
  if (statement && ts.isExpressionStatement(statement)) {
    walk(statement.expression, "");
  }

  return duplicates;
}

function collectLeafPaths(value, prefix = "") {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return prefix ? [prefix] : [];
  }

  return Object.entries(value).flatMap(([key, nested]) =>
    collectLeafPaths(nested, prefix ? `${prefix}.${key}` : key),
  );
}

/** 叶子必须是字符串；运行时遇到其他类型会直接显示翻译键。 */
function collectNonStringLeafPaths(value, prefix = "") {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return Object.entries(value).flatMap(([key, nested]) =>
      collectNonStringLeafPaths(nested, prefix ? `${prefix}.${key}` : key),
    );
  }

  return typeof value === "string" ? [] : [prefix || "(root)"];
}

function validateLocale(locale) {
  const relativePath = getMessagePath(locale);
  const absolutePath = getMessageAbsolutePath(locale);

  if (!fs.existsSync(absolutePath)) {
    console.error(`   Error: message file not found: ${relativePath}`);
    return null;
  }

  const source = readJsonSource(absolutePath);
  const duplicates = findDuplicateJsonObjectKeys(source);
  if (duplicates.length > 0) {
    console.error(`   Error: duplicate object keys in ${relativePath}:`);
    for (const duplicate of duplicates.slice(0, 10)) {
      console.error(`      - ${duplicate.path} (line ${duplicate.line})`);
    }
    return null;
  }

  const messages = JSON.parse(source);
  const nonStringPaths = collectNonStringLeafPaths(messages);
  if (nonStringPaths.length > 0) {
    console.error(`   Error: non-string message values in ${relativePath}:`);
    for (const nonStringPath of nonStringPaths.slice(0, 10)) {
      console.error(`      - ${nonStringPath}`);
    }
    return null;
  }

  const leafKeys = new Set(collectLeafPaths(messages));
  return { locale, leafKeys, totalKeys: leafKeys.size };
}

function compareLocales(localeData) {
  const locales = Object.keys(localeData);
  if (locales.length < 2) return true;

  const [firstLocale, ...otherLocales] = locales;
  const firstData = localeData[firstLocale];
  let allMatch = true;

  for (const locale of otherLocales) {
    const data = localeData[locale];
    const missing = [...firstData.leafKeys].filter(
      (key) => !data.leafKeys.has(key),
    );
    const extra = [...data.leafKeys].filter(
      (key) => !firstData.leafKeys.has(key),
    );

    if (missing.length > 0 || extra.length > 0) {
      console.error(`   Error: ${locale} does not match ${firstLocale}`);
      for (const key of missing) {
        console.error(`      - missing in ${locale}: ${key}`);
      }
      for (const key of extra) {
        console.error(`      - extra in ${locale}: ${key}`);
      }
      allMatch = false;
    }
  }

  return allMatch;
}

function loadTypeScriptModule(filePath, rootDir) {
  const tsconfigPath = path.join(rootDir, "tsconfig.json");
  const prevTsconfig = process.env.TSX_TSCONFIG_PATH;
  const { register } = require("tsx/cjs/api");

  if (fs.existsSync(tsconfigPath)) {
    process.env.TSX_TSCONFIG_PATH = tsconfigPath;
  }

  const unregister = register();
  try {
    // eslint-disable-next-line security/detect-non-literal-require -- 路径由受控配置与静态注册表拼接，仅加载本仓内容模块
    return require(filePath);
  } finally {
    unregister();
    if (prevTsconfig === undefined) {
      delete process.env.TSX_TSCONFIG_PATH;
    } else {
      process.env.TSX_TSCONFIG_PATH = prevTsconfig;
    }
  }
}

/** 校验已启用的非首页静态内容页（contentSlug 非空）在各语言下的 metadata.title 非空。 */
function validateStaticPageTitles(rootDir = ROOT, locales = I18N_LOCALES) {
  const pagesConfigPath = path.join(
    rootDir,
    "src",
    "config",
    "pages.config.ts",
  );
  if (!fs.existsSync(pagesConfigPath)) {
    return true;
  }

  const { PUBLIC_STATIC_PAGE_DEFINITIONS } = loadTypeScriptModule(
    pagesConfigPath,
    rootDir,
  );
  const enabledContentPages = PUBLIC_STATIC_PAGE_DEFINITIONS.filter(
    (definition) => definition.contentSlug !== null,
  );
  if (enabledContentPages.length === 0) {
    return true;
  }

  const staticPagesRelativePath = path.posix.join(
    "src",
    "lib",
    "content",
    "static-pages.ts",
  );
  const staticPagesPath = path.join(rootDir, staticPagesRelativePath);
  if (!fs.existsSync(staticPagesPath)) {
    console.error(
      `   Error: static pages registry not found: ${staticPagesRelativePath}`,
    );
    return false;
  }

  const staticPagesModule = loadTypeScriptModule(staticPagesPath, rootDir);
  if (typeof staticPagesModule?.getStaticPage !== "function") {
    console.error(
      `   Error: static pages registry does not export getStaticPage: ${staticPagesRelativePath}`,
    );
    return false;
  }

  let allValid = true;

  for (const locale of locales) {
    for (const definition of enabledContentPages) {
      const slug = definition.contentSlug;
      try {
        const page = staticPagesModule.getStaticPage(slug, locale);
        const title = page?.metadata?.title;

        if (typeof title !== "string" || title.trim().length === 0) {
          console.error(
            `   Error: empty or whitespace-only metadata.title for page "${definition.pageType}" (slug "${slug}", locale "${locale}") in ${staticPagesRelativePath}`,
          );
          allValid = false;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(
          `   Error: invalid static page "${definition.pageType}" (slug "${slug}", locale "${locale}") in ${staticPagesRelativePath}: ${message}`,
        );
        allValid = false;
      }
    }
  }

  return allValid;
}

function runTranslationCheck() {
  console.log("Translation Validation (one canonical file per locale)");
  console.log("=======================================================");

  const localeData = {};
  let allValid = true;

  for (const locale of I18N_LOCALES) {
    const result = validateLocale(locale);
    if (!result) {
      allValid = false;
      continue;
    }
    localeData[locale] = result;
    console.log(`   ${getMessagePath(locale)}: ${result.totalKeys} total keys`);
  }

  if (allValid && !compareLocales(localeData)) allValid = false;
  if (!validateStaticPageTitles()) allValid = false;
  if (!allValid) {
    console.error("\nValidation failed.\n");
    return false;
  }

  console.log("\nAll validations passed.");
  return true;
}

if (require.main === module) {
  if (!runTranslationCheck()) process.exitCode = 1;
}

module.exports = {
  findDuplicateJsonObjectKeys,
};
