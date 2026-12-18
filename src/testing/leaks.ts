// Test-only: the key-leak scan. Same rule as Funda's own keyleaktest.

/** True when `text` contains any 16 consecutive characters of `key`. */
export function leaks(text: string, key: string): boolean {
  for (let start = 0; start + 16 <= key.length; start += 1) {
    if (text.includes(key.slice(start, start + 16))) return true;
  }
  return false;
}
