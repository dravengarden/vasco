export function shouldRetry(success: boolean, remaining: number): boolean {
  return !success && remaining > 0;
}
