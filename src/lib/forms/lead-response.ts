/**
 * Shared success-shape decode for the lead APIs.
 *
 * Production lead writes through `/api/inquiry` return the same success envelope
 * (`{ success: true, data: { referenceId } }`). This is the single place that
 * reads the public reference id. Each form keeps its own *error* mapping layer;
 * only the shared success shape lives here.
 */
export function readLeadReferenceId(
  ok: boolean,
  payload: unknown,
): string | null {
  if (!ok || typeof payload !== "object" || payload === null) {
    return null;
  }

  const candidate = payload as {
    success?: unknown;
    data?: { referenceId?: unknown } | null;
  };

  if (
    candidate.success === true &&
    typeof candidate.data?.referenceId === "string"
  ) {
    // 空串或纯空白不能视为已确认回执，防止伪成功误触发转化或清空草稿。
    const referenceId = candidate.data.referenceId.trim();
    return referenceId.length > 0 ? referenceId : null;
  }

  return null;
}
