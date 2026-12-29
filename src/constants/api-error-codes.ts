/**
 * API Error Codes
 *
 * Standardized error codes for all API responses.
 * These codes are stable identifiers for machine consumption.
 *
 * Naming convention: CATEGORY_ACTION_DETAIL
 */

// ============================================
// Common Error Codes (used across multiple APIs)
// ============================================

export const API_ERROR_CODES = {
  // Rate limiting
  RATE_LIMIT_EXCEEDED: "RATE_LIMIT_EXCEEDED",

  // Request validation
  INVALID_JSON_BODY: "INVALID_JSON_BODY",
  INVALID_REQUEST: "INVALID_REQUEST",
  PAYLOAD_TOO_LARGE: "PAYLOAD_TOO_LARGE",
  UNSUPPORTED_MEDIA_TYPE: "UNSUPPORTED_MEDIA_TYPE",

  // ============================================
  // Inquiry API
  // ============================================
  INQUIRY_VALIDATION_FAILED: "INQUIRY_VALIDATION_FAILED",
  INQUIRY_PROCESSING_ERROR: "INQUIRY_PROCESSING_ERROR",
  INQUIRY_DELIVERY_UNCERTAIN: "INQUIRY_DELIVERY_UNCERTAIN",

  // ============================================
  // Turnstile Verification API
  // ============================================
  TURNSTILE_REQUIRED: "TURNSTILE_REQUIRED",
  TURNSTILE_REJECTED: "TURNSTILE_REJECTED",
  TURNSTILE_UNAVAILABLE: "TURNSTILE_UNAVAILABLE",
} as const;

export type ApiErrorCode =
  (typeof API_ERROR_CODES)[keyof typeof API_ERROR_CODES];
