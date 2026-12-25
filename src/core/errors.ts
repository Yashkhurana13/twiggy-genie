export type ErrorCode =
  | 'INVALID_INPUT' | 'UNAUTHENTICATED' | 'FORBIDDEN' | 'NOT_FOUND' | 'RATE_LIMITED' | 'EMAIL_TAKEN'
  | 'VOICE_UNAVAILABLE' | 'PAYLOAD_TOO_LARGE' | 'UNSUPPORTED_MEDIA_TYPE'
  | 'DIET_BLOCKED' | 'ALLERGEN_BLOCKED' | 'RESTAURANT_CLOSED' | 'OUT_OF_DELIVERY_AREA'
  | 'CART_EMPTY' | 'CART_HAS_OTHER_RESTAURANT' | 'CART_ITEMS_CONFLICT' | 'QUANTITY_LIMIT' | 'OVER_MAX_TOTAL'
  | 'CONFIRMATION_INVALID' | 'CONFIRMATION_EXPIRED' | 'CONFIRMATION_USED' | 'CART_CHANGED'
  | 'ACKNOWLEDGEMENT_REQUIRED' | 'CANNOT_CANCEL';

export class AppError extends Error {
  constructor(
    public code: ErrorCode,
    message: string = code,
    public nextStep: string = 'Check the request and try again.',
    public details?: unknown,
    public retryAfter?: number,
  ) {
    super(message);
    this.name = 'AppError';
  }
}
