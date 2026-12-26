export type SupportedOgImageMediaType =
  "image/png" | "image/webp" | "image/jpeg";

export interface OgImageTarget {
  readonly isSameOrigin: boolean;
  readonly isAbsoluteConfig: boolean;
  readonly resolvedUrl: URL;
  /** Local path + query string (e.g. "/cards/share?v=1") when same-origin, null otherwise. */
  readonly localFetchPath: string | null;
}

export interface RenderedOgMetadata {
  readonly ogImage: string | null;
  readonly ogTitle: string | null;
  readonly ogSiteName: string | null;
  readonly pageTitle: string;
}

export interface ExpectedOgMetadata {
  readonly configuredOgImage: string;
  readonly serverBaseUrl: string;
  readonly siteName: string;
  readonly expectedPageTitle?: string;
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
 * Resolve the configured ogImage against the local test server base URL to
 * determine whether it is same-origin (safe to fetch locally) or cross-origin
 * (external CDN URL — must not be fetched over the network).
 */
export function resolveOgImageTarget(
  configuredOgImage: string,
  serverBaseUrl: string,
): OgImageTarget {
  const serverOrigin = new URL(serverBaseUrl).origin;
  const isAbsoluteConfig = /^https?:\/\//iu.test(configuredOgImage);
  const resolvedUrl = new URL(configuredOgImage, serverBaseUrl);
  const isSameOrigin = resolvedUrl.origin === serverOrigin;

  return {
    isSameOrigin,
    isAbsoluteConfig,
    resolvedUrl,
    localFetchPath: isSameOrigin
      ? `${resolvedUrl.pathname}${resolvedUrl.search}`
      : null,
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
 * active site configuration.
 */
export function assertRenderedOgMetadata(
  rendered: RenderedOgMetadata,
  expected: ExpectedOgMetadata,
): void {
  if (!rendered.ogImage || rendered.ogImage.trim().length === 0) {
    throw new Error(
      "Expected rendered meta[property='og:image'] to be present.",
    );
  }

  const target = resolveOgImageTarget(
    expected.configuredOgImage,
    expected.serverBaseUrl,
  );
  const renderedUrl = new URL(rendered.ogImage);

  if (target.isAbsoluteConfig) {
    if (renderedUrl.href !== target.resolvedUrl.href) {
      throw new Error(
        `Rendered og:image "${renderedUrl.href}" does not match configured absolute ogImage "${target.resolvedUrl.href}".`,
      );
    }
  } else if (
    renderedUrl.pathname !== target.resolvedUrl.pathname ||
    renderedUrl.search !== target.resolvedUrl.search
  ) {
    throw new Error(
      `Rendered og:image "${renderedUrl.pathname}${renderedUrl.search}" does not match configured ogImage "${target.resolvedUrl.pathname}${target.resolvedUrl.search}".`,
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
