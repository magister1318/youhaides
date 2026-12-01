/** Small named values that outlive a restart as local settings. */
export interface Settings {
  get<T>(key: string): T | undefined;
  set(key: string, value: unknown): void;
  snapshot(): Record<string, unknown>;
  replace(values: Record<string, unknown>): void;
}

export class MemorySettings implements Settings {
  private values = new Map<string, unknown>();
  get<T>(key: string): T | undefined {
    return this.values.get(key) as T | undefined;
  }
  set(key: string, value: unknown): void {
    this.values.set(key, value);
  }
  snapshot(): Record<string, unknown> { return Object.fromEntries(this.values); }
  replace(values: Record<string, unknown>): void { this.values = new Map(Object.entries(values)); }
}
