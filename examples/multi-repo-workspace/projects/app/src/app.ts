export function greeting(name: string, normalize: (value: string) => string): string {
  return `Hello, ${normalize(name)}!`;
}
