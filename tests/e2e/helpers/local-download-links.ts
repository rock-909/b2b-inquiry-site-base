export interface RenderedLinkDescriptor {
  readonly href: string | null;
  readonly hasDownloadAttribute: boolean;
}

export interface LocalDownloadLinkCandidate {
  readonly sourcePage: string;
  readonly href: string;
  readonly probeUrl: string;
  readonly hasDownloadAttribute: boolean;
}

export interface CollectLocalDownloadLinksOptions {
  readonly links: readonly RenderedLinkDescriptor[];
  readonly pageUrl: string;
  readonly allowedOrigin: string;
  readonly registeredPaths: readonly string[];
  readonly locales: readonly string[];
}

export interface LocalDownloadProbeResponse {
  readonly status: number;
  readonly location: string | null;
}

export type LocalDownloadProbeFn = (
  url: string,
  method: "HEAD" | "GET",
) => Promise<LocalDownloadProbeResponse>;

export interface VerifyLocalDownloadLinksOptions extends CollectLocalDownloadLinksOptions {
  readonly probe: LocalDownloadProbeFn;
  readonly maxRedirects?: number;
}

const DEFAULT_MAX_REDIRECTS = 5;
const HTTP_STATUS_OK_MIN = 200;
const HTTP_STATUS_OK_MAX = 299;
const HTTP_STATUS_REDIRECT_MIN = 300;
const HTTP_STATUS_REDIRECT_MAX = 399;
const HTTP_STATUS_METHOD_NOT_ALLOWED = 405;
const HTTP_STATUS_NOT_IMPLEMENTED = 501;

// 仅检查末段文件名是否带 1-10 位字母数字后缀，不硬编码目录或文件名白名单。
const FILE_EXTENSION_PATTERN = /^[^/.][^/]*\.[a-z0-9]{1,10}$/iu;
const URI_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:/iu;

function isHttpProtocol(protocol: string): boolean {
  return protocol === "http:" || protocol === "https:";
}

function parseHttpUrl(raw: string, label: string): URL {
  const parsed = new URL(raw);
  if (!isHttpProtocol(parsed.protocol)) {
    throw new Error(`Expected an http(s) ${label}, received "${raw}".`);
  }
  return parsed;
}

function formatOriginPathSearch(url: URL): string {
  return `${url.origin}${url.pathname}${url.search}`;
}

function normalizePathname(pathname: string): string {
  const withLeadingSlash = pathname.startsWith("/") ? pathname : `/${pathname}`;
  if (withLeadingSlash.length > 1 && withLeadingSlash.endsWith("/")) {
    return withLeadingSlash.slice(0, -1);
  }
  return withLeadingSlash;
}

function safeDecodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function isRegisteredInternalPath(
  pathname: string,
  registeredPaths: ReadonlySet<string>,
  locales: readonly string[],
): boolean {
  const normalized = normalizePathname(pathname);
  if (registeredPaths.has(normalized)) {
    return true;
  }

  for (const locale of locales) {
    const localePrefix = `/${locale}`;
    if (normalized === localePrefix) {
      if (registeredPaths.has("/")) {
        return true;
      }
      continue;
    }
    if (normalized.startsWith(`${localePrefix}/`)) {
      const stripped = normalizePathname(normalized.slice(localePrefix.length));
      if (registeredPaths.has(stripped)) {
        return true;
      }
    }
  }

  return false;
}

function hasFileExtensionSegment(pathname: string): boolean {
  if (pathname.endsWith("/")) {
    return false;
  }
  const lastSlashIndex = pathname.lastIndexOf("/");
  const rawLastSegment = pathname.slice(lastSlashIndex + 1);
  if (rawLastSegment.length === 0) {
    return false;
  }
  const decodedSegment = safeDecodePathSegment(rawLastSegment);
  if (decodedSegment === "." || decodedSegment === "..") {
    return false;
  }
  return FILE_EXTENSION_PATTERN.test(decodedSegment);
}

function resolveCandidateUrl(
  rawHref: string | null,
  parsedPageUrl: URL,
  allowedOrigin: string,
): URL | null {
  const trimmed = rawHref?.trim() ?? "";
  if (
    trimmed.length === 0 ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("//")
  ) {
    return null;
  }

  let resolved: URL;
  try {
    resolved = URI_SCHEME_PATTERN.test(trimmed)
      ? new URL(trimmed)
      : new URL(trimmed, parsedPageUrl);
  } catch {
    return null;
  }

  if (!isHttpProtocol(resolved.protocol)) {
    return null;
  }
  if (resolved.origin !== allowedOrigin) {
    return null;
  }

  return resolved;
}

/**
 * 从页面真实渲染的 `<a href>` 描述列表中窄范围筛选指向本地下载资源的同源链接，
 * 跳过已注册内部路由（含配置语种前缀）、锚点、协议相对与跨源/非 HTTP(S) 协议，
 * 保留 query string、百分号编码与 Unicode 路径，仅剥离 `#fragment`。
 */
export function collectLocalDownloadLinkCandidates(
  options: CollectLocalDownloadLinksOptions,
): LocalDownloadLinkCandidate[] {
  const parsedAllowed = parseHttpUrl(options.allowedOrigin, "allowedOrigin");
  const parsedPageUrl = parseHttpUrl(options.pageUrl, "pageUrl");
  const sourcePage = `${parsedPageUrl.pathname}${parsedPageUrl.search}`;

  const normalizedRegisteredPaths = new Set(
    options.registeredPaths.map((path) =>
      normalizePathname(new URL(path, parsedAllowed.origin).pathname),
    ),
  );
  const normalizedLocales = options.locales
    .map((locale) => locale.trim().replace(/^\/+|\/+$/gu, ""))
    .filter((locale) => locale.length > 0);

  const seenProbeUrls = new Set<string>();
  const candidates: LocalDownloadLinkCandidate[] = [];

  for (const descriptor of options.links) {
    const resolved = resolveCandidateUrl(
      descriptor.href,
      parsedPageUrl,
      parsedAllowed.origin,
    );
    if (resolved === null) {
      continue;
    }

    if (
      isRegisteredInternalPath(
        resolved.pathname,
        normalizedRegisteredPaths,
        normalizedLocales,
      )
    ) {
      continue;
    }

    const matchesDownload =
      descriptor.hasDownloadAttribute ||
      hasFileExtensionSegment(resolved.pathname);
    if (!matchesDownload) {
      continue;
    }

    const probeUrl = formatOriginPathSearch(resolved);
    if (seenProbeUrls.has(probeUrl)) {
      continue;
    }
    seenProbeUrls.add(probeUrl);

    candidates.push({
      sourcePage,
      href: descriptor.href?.trim() ?? "",
      probeUrl,
      hasDownloadAttribute: descriptor.hasDownloadAttribute,
    });
  }

  return candidates;
}

async function probeSingleHop(
  probe: LocalDownloadProbeFn,
  url: string,
  allowedOrigin: string,
): Promise<LocalDownloadProbeResponse> {
  // 每次发起请求前均强制校验同源，避免任何意外跨源请求。
  const parsedUrl = parseHttpUrl(url, "probe URL");
  if (parsedUrl.origin !== allowedOrigin) {
    throw new Error(
      `Refused cross-origin probe URL "${url}" (expected origin "${allowedOrigin}").`,
    );
  }

  const headResponse = await probe(url, "HEAD");
  if (
    headResponse.status === HTTP_STATUS_METHOD_NOT_ALLOWED ||
    headResponse.status === HTTP_STATUS_NOT_IMPLEMENTED
  ) {
    return probe(url, "GET");
  }
  return headResponse;
}

async function probeCandidate(
  candidate: LocalDownloadLinkCandidate,
  allowedOrigin: string,
  probe: LocalDownloadProbeFn,
  maxRedirects: number,
): Promise<string | null> {
  const visited = new Set<string>([candidate.probeUrl]);
  let currentUrl = candidate.probeUrl;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const response = await probeSingleHop(probe, currentUrl, allowedOrigin);
    const { status, location } = response;

    if (status >= HTTP_STATUS_OK_MIN && status <= HTTP_STATUS_OK_MAX) {
      return null;
    }

    if (
      status >= HTTP_STATUS_REDIRECT_MIN &&
      status <= HTTP_STATUS_REDIRECT_MAX
    ) {
      const trimmedLocation = location?.trim() ?? "";
      if (trimmedLocation.length === 0) {
        return `sourcePage="${candidate.sourcePage}" href="${candidate.href}" probeUrl="${currentUrl}" returned HTTP ${status} without a Location header`;
      }

      let nextUrl: URL;
      try {
        nextUrl = new URL(trimmedLocation, currentUrl);
      } catch {
        return `sourcePage="${candidate.sourcePage}" href="${candidate.href}" probeUrl="${currentUrl}" returned HTTP ${status} with invalid Location "${trimmedLocation}"`;
      }

      if (!isHttpProtocol(nextUrl.protocol)) {
        return `sourcePage="${candidate.sourcePage}" href="${candidate.href}" probeUrl="${currentUrl}" redirected to unsupported protocol "${nextUrl.protocol}"`;
      }

      // 同源链接跳转到外部源时立即停止，不请求外部源也不判失败。
      if (nextUrl.origin !== allowedOrigin) {
        return null;
      }

      const nextProbeUrl = formatOriginPathSearch(nextUrl);
      if (visited.has(nextProbeUrl)) {
        return `sourcePage="${candidate.sourcePage}" href="${candidate.href}" hit a redirect loop at "${nextProbeUrl}"`;
      }

      if (hop === maxRedirects) {
        return `sourcePage="${candidate.sourcePage}" href="${candidate.href}" exceeded maxRedirects (${maxRedirects}) at "${nextProbeUrl}"`;
      }

      visited.add(nextProbeUrl);
      currentUrl = nextProbeUrl;
      continue;
    }

    return `sourcePage="${candidate.sourcePage}" href="${candidate.href}" probeUrl="${currentUrl}" returned HTTP ${status}`;
  }

  return `sourcePage="${candidate.sourcePage}" href="${candidate.href}" exceeded maxRedirects (${maxRedirects})`;
}

/**
 * 筛选并探测页面中所有本地下载链接（先 HEAD，遇 405/501 回退 GET，受控跟随同源重定向），
 * 无下载链接的普通页面直接通过；存在不可达链接时抛出包含来源页、坏链 href 与失败原因的错误。
 */
export async function verifyLocalDownloadLinks(
  options: VerifyLocalDownloadLinksOptions,
): Promise<LocalDownloadLinkCandidate[]> {
  const parsedAllowed = parseHttpUrl(options.allowedOrigin, "allowedOrigin");
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const candidates = collectLocalDownloadLinkCandidates(options);

  if (candidates.length === 0) {
    return candidates;
  }

  const failures: string[] = [];
  for (const candidate of candidates) {
    const failure = await probeCandidate(
      candidate,
      parsedAllowed.origin,
      options.probe,
      maxRedirects,
    );
    if (failure !== null) {
      failures.push(failure);
    }
  }

  if (failures.length > 0) {
    throw new Error(
      `Broken local download link(s) detected:\n- ${failures.join("\n- ")}`,
    );
  }

  return candidates;
}
