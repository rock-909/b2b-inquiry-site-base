export type SupportedOgImageMediaType =
  "image/png" | "image/webp" | "image/jpeg";

export interface OgImageTarget {
  readonly isSameOrigin: boolean;
  readonly isAbsoluteConfig: boolean;
  readonly resolvedUrl: URL;
  /**
   * Absolute local-origin request URL (origin + pathname + search, e.g.
   * "http://localhost:3000/cards/share?v=1") when same-origin, null otherwise.
   */
  readonly localFetchUrl: string | null;
}

export interface RenderedOgMetadata {
  readonly ogImage: string | null;
  readonly ogTitle: string | null;
  readonly ogSiteName: string | null;
  readonly pageTitle: string;
}

export interface ExpectedOgMetadata {
  readonly configuredOgImage: string;
  readonly siteOrigin: string;
  readonly siteName: string;
  readonly expectedPageTitle?: string;
}

function isHttpProtocol(protocol: string): boolean {
  return protocol === "http:" || protocol === "https:";
}

function parseConfiguredOgImage(
  configuredOgImage: string,
  baseOrigin: string,
): { readonly isAbsoluteConfig: boolean; readonly resolvedUrl: URL } {
  const trimmed = configuredOgImage.trim();
  if (trimmed.length === 0) {
    throw new Error("Configured ogImage must not be empty.");
  }
  if (trimmed.startsWith("//")) {
    throw new Error(
      `Protocol-relative ogImage URL "${configuredOgImage}" is not allowed.`,
    );
  }

  const parsedBase = new URL(baseOrigin);
  if (!isHttpProtocol(parsedBase.protocol)) {
    throw new Error(
      `Expected an http(s) base origin, received "${baseOrigin}".`,
    );
  }

  const isAbsoluteConfig = /^[a-z][a-z0-9+.-]*:/iu.test(trimmed);
  const resolvedUrl = isAbsoluteConfig
    ? new URL(trimmed)
    : new URL(trimmed, parsedBase.origin);

  if (!isHttpProtocol(resolvedUrl.protocol)) {
    throw new Error(
      `Unsupported ogImage URL protocol "${resolvedUrl.protocol}" in "${configuredOgImage}".`,
    );
  }

  return { isAbsoluteConfig, resolvedUrl };
}

function formatOriginPathSearch(url: URL): string {
  return `${url.origin}${url.pathname}${url.search}`;
}

const BUILT_IN_WEBSERVER_ORIGIN = "http://localhost:3000";
const PRODUCTION_FALLBACK_SITE_ORIGIN = "https://example.invalid";

interface ResolveConfiguredSiteOriginOptions {
  readonly hasExplicitEnvBaseUrl?: boolean;
  readonly usesBuiltInWebServer?: boolean;
}

/**
 * 解析相对元数据 URL 对应的预期公开站点 origin，不依赖页面 DOM 元素（如
 * `link[rel="canonical"]`）进行自证。
 *
 * 按 `playwright.config.ts` 的运行模式区分：
 * - 内置 `webServer` 模式（未设置 `STAGING_URL` 与 `PLAYWRIGHT_BASE_URL`）会在构建
 *   服务进程内将 `NEXT_PUBLIC_SITE_URL` 和 `NEXT_PUBLIC_BASE_URL` 覆盖为
 *   `http://localhost:3000`，不受父进程环境变量影响。
 * - 外部/独立服务模式（设置了 `STAGING_URL` 或 `PLAYWRIGHT_BASE_URL`）针对独立
 *   构建的服务运行，其 `metadataBase` 来自显式配置的公开 origin
 *   （`NEXT_PUBLIC_SITE_URL` / `SINGLE_SITE_CONFIG.baseUrl`）或生产默认兜底
 *   `https://example.invalid`（除非显式配置，否则绝不取回环取样地址）。
 */
export function resolveConfiguredSiteOrigin(
  configuredBaseUrl: string,
  actualServerOrigin: string,
  options: ResolveConfiguredSiteOriginOptions = {},
): string {
  const parsedServer = new URL(actualServerOrigin);
  if (!isHttpProtocol(parsedServer.protocol)) {
    throw new Error(
      `Expected an http(s) server origin, received "${actualServerOrigin}".`,
    );
  }

  const parsedConfigured = new URL(configuredBaseUrl);
  if (!isHttpProtocol(parsedConfigured.protocol)) {
    throw new Error(
      `Expected an http(s) configured base URL, received "${configuredBaseUrl}".`,
    );
  }

  const usesBuiltInWebServer =
    options.usesBuiltInWebServer ??
    !(
      process.env.STAGING_URL?.trim() || process.env.PLAYWRIGHT_BASE_URL?.trim()
    );

  if (usesBuiltInWebServer) {
    return BUILT_IN_WEBSERVER_ORIGIN;
  }

  const hasExplicitEnvBaseUrl =
    options.hasExplicitEnvBaseUrl ??
    Boolean(
      process.env.NEXT_PUBLIC_SITE_URL?.trim() ||
      process.env.NEXT_PUBLIC_BASE_URL?.trim(),
    );

  if (
    !hasExplicitEnvBaseUrl &&
    parsedConfigured.origin === BUILT_IN_WEBSERVER_ORIGIN
  ) {
    return PRODUCTION_FALLBACK_SITE_ORIGIN;
  }

  return parsedConfigured.origin;
}

/**
 * 基于本地测试服务 origin 解析来自 DOM 或配置的资源 URL，并在调用绕过浏览器
 * `page.context().route(...)` 拦截器的 Playwright `APIRequestContext`
 * （`request.get`）之前，拒绝空值、协议相对、非 HTTP(S) 或跨源 URL。
 */
export function resolveSameOriginAssetUrl(
  candidateUrl: string,
  allowedOrigin: string,
): string {
  const trimmed = candidateUrl.trim();
  if (trimmed.length === 0) {
    throw new Error("Asset URL must not be empty.");
  }
  if (trimmed.startsWith("//")) {
    throw new Error(
      `Protocol-relative asset URL "${candidateUrl}" is not allowed.`,
    );
  }

  const parsedAllowed = new URL(allowedOrigin);
  if (!isHttpProtocol(parsedAllowed.protocol)) {
    throw new Error(
      `Expected an http(s) allowed origin, received "${allowedOrigin}".`,
    );
  }

  const hasScheme = /^[a-z][a-z0-9+.-]*:/iu.test(trimmed);
  const resolved = hasScheme
    ? new URL(trimmed)
    : new URL(trimmed, parsedAllowed.origin);

  if (!isHttpProtocol(resolved.protocol)) {
    throw new Error(
      `Unsupported asset URL protocol "${resolved.protocol}" in "${candidateUrl}".`,
    );
  }

  if (resolved.origin !== parsedAllowed.origin) {
    throw new Error(
      `Cross-origin asset URL "${resolved.href}" is not allowed (expected origin "${parsedAllowed.origin}").`,
    );
  }

  return formatOriginPathSearch(resolved);
}

/**
 * Returns true when candidateUrl is an HTTP(S) URL whose origin differs from
 * allowedOrigin (used to block/abort non-local traffic in Playwright routes).
 */
export function isExternalHttpUrl(
  candidateUrl: string,
  allowedOrigin: string,
): boolean {
  const parsedAllowedOrigin = new URL(allowedOrigin).origin;
  const parsedCandidate = new URL(candidateUrl);
  return (
    isHttpProtocol(parsedCandidate.protocol) &&
    parsedCandidate.origin !== parsedAllowedOrigin
  );
}

/**
 * Parse and normalize the media type portion of a Content-Type header
 * (strip parameters such as `; charset=utf-8`, trim whitespace, lowercase).
 */
export function normalizeMediaType(contentType: string | undefined): string {
  if (!contentType) {
    return "";
  }
  return contentType.split(";")[0]?.trim().toLowerCase() ?? "";
}

function hasValidMagicBytes(
  mediaType: SupportedOgImageMediaType,
  body: Buffer,
): boolean {
  switch (mediaType) {
    case "image/png":
      return (
        body.length >= 8 &&
        body.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
      );
    case "image/webp":
      return (
        body.length >= 12 &&
        body.subarray(0, 4).toString("ascii") === "RIFF" &&
        body.subarray(8, 12).toString("ascii") === "WEBP"
      );
    case "image/jpeg":
      return (
        body.length >= 3 && body.subarray(0, 3).toString("hex") === "ffd8ff"
      );
    default:
      return false;
  }
}

/**
 * Validate an OG image response strictly by normalized full media type and
 * matching magic bytes — never by URL filename extension.
 */
export function assertValidOgImageResponse(
  contentType: string | undefined,
  body: Buffer,
): SupportedOgImageMediaType {
  const mediaType = normalizeMediaType(contentType);
  if (
    mediaType !== "image/png" &&
    mediaType !== "image/webp" &&
    mediaType !== "image/jpeg"
  ) {
    throw new Error(
      `Unsupported or malformed OG image Content-Type "${contentType ?? ""}" (normalized: "${mediaType}"). Expected image/png, image/webp, or image/jpeg.`,
    );
  }

  if (!hasValidMagicBytes(mediaType, body)) {
    throw new Error(
      `OG image body magic bytes do not match Content-Type "${mediaType}" (received ${body.length} bytes).`,
    );
  }

  return mediaType;
}

/**
 * Resolve the configured ogImage against the actual local test server origin to
 * determine whether it is same-origin (safe to fetch locally via an explicit
 * absolute URL) or cross-origin (external CDN URL — must not be fetched).
 */
export function resolveOgImageTarget(
  configuredOgImage: string,
  localServerOrigin: string,
): OgImageTarget {
  const serverOrigin = new URL(localServerOrigin).origin;
  const { isAbsoluteConfig, resolvedUrl } = parseConfiguredOgImage(
    configuredOgImage,
    serverOrigin,
  );
  const isSameOrigin = resolvedUrl.origin === serverOrigin;
  const localFetchUrl = isSameOrigin
    ? formatOriginPathSearch(resolvedUrl)
    : null;

  if (
    localFetchUrl !== null &&
    new URL(localFetchUrl).origin !== serverOrigin
  ) {
    throw new Error(
      `Resolved local OG fetch URL "${localFetchUrl}" does not match local server origin "${serverOrigin}".`,
    );
  }

  return {
    isSameOrigin,
    isAbsoluteConfig,
    resolvedUrl,
    localFetchUrl,
  };
}

function hasExpectedIdentity(
  value: string,
  siteName: string,
  expectedPageTitle?: string,
): boolean {
  if (value.includes(siteName)) {
    return true;
  }
  return (
    expectedPageTitle !== undefined &&
    expectedPageTitle.length > 0 &&
    value.includes(expectedPageTitle)
  );
}

/**
 * Verify that rendered Open Graph and document identity metadata match the
 * active site configuration using exact origin + pathname + search comparison.
 */
export function assertRenderedOgMetadata(
  rendered: RenderedOgMetadata,
  expected: ExpectedOgMetadata,
): void {
  const renderedOgImage = rendered.ogImage?.trim() ?? "";
  if (renderedOgImage.length === 0) {
    throw new Error(
      "Expected rendered meta[property='og:image'] to be present.",
    );
  }
  if (renderedOgImage.startsWith("//")) {
    throw new Error(
      `Rendered og:image "${renderedOgImage}" must be an absolute http(s) URL, not protocol-relative.`,
    );
  }

  const { resolvedUrl: expectedDeclaredUrl } = parseConfiguredOgImage(
    expected.configuredOgImage,
    expected.siteOrigin,
  );
  const renderedUrl = new URL(renderedOgImage);
  if (!isHttpProtocol(renderedUrl.protocol)) {
    throw new Error(
      `Rendered og:image "${renderedOgImage}" must use http: or https: protocol.`,
    );
  }

  const expectedExact = formatOriginPathSearch(expectedDeclaredUrl);
  const renderedExact = formatOriginPathSearch(renderedUrl);
  if (renderedExact !== expectedExact) {
    throw new Error(
      `Rendered og:image "${renderedExact}" does not match configured ogImage "${expectedExact}".`,
    );
  }

  if (rendered.ogSiteName !== expected.siteName) {
    throw new Error(
      `Rendered og:site_name "${rendered.ogSiteName ?? ""}" does not match configured site name "${expected.siteName}".`,
    );
  }

  const trimmedPageTitle = rendered.pageTitle.trim();
  if (
    trimmedPageTitle.length === 0 ||
    trimmedPageTitle.includes("{{") ||
    !hasExpectedIdentity(
      trimmedPageTitle,
      expected.siteName,
      expected.expectedPageTitle,
    )
  ) {
    throw new Error(
      `Rendered page title "${rendered.pageTitle}" does not match configured site/page identity ("${expected.siteName}").`,
    );
  }

  const trimmedOgTitle = rendered.ogTitle?.trim() ?? "";
  if (
    trimmedOgTitle.length === 0 ||
    trimmedOgTitle.includes("{{") ||
    !hasExpectedIdentity(
      trimmedOgTitle,
      expected.siteName,
      expected.expectedPageTitle,
    )
  ) {
    throw new Error(
      `Rendered og:title "${rendered.ogTitle ?? ""}" does not match configured site/page identity ("${expected.siteName}").`,
    );
  }
}
