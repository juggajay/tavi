// (long enough for a dictated brief with every detail of a job; far past it is almost certainly a paste gone wrong)
export const TYPED_MAX = 20_000;
export const TYPED_TOO_LONG = "That message is too long. Keep it to 20,000 characters. Your draft is still here.";
export type TypedResult = { sent: boolean; error?: string };
