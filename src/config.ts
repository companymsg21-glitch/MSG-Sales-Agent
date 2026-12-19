/** Runtime configuration mirroring saathi/config.py (env vars only; no secrets in code). */

export class Config {
  private values: Record<string, string>;

  constructor(overrides: Record<string, string> = {}) {
    this.values = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined) this.values[k] = v;
    }
    for (const [k, v] of Object.entries(overrides)) {
      this.values[k] = v;
    }
  }

  get(key: string, defaultValue = ''): string {
    const val = this.values[key];
    const trimmed = (val === undefined ? '' : String(val)).trim();
    if (!trimmed && key === 'COMPATIBLE_API_KEY') {
      const alias = this.values.GROQ_API_KEY;
      if (alias !== undefined && String(alias).trim()) {
        return String(alias).trim();
      }
    }
    return trimmed || String(defaultValue).trim();
  }

  yes(key: string): boolean {
    return ['1', 'yes', 'true', 'on'].includes(this.get(key).toLowerCase());
  }

  num(key: string, defaultValue: number, min: number, max: number): number {
    const raw = this.get(key, String(defaultValue));
    const n = Number.parseInt(raw, 10);
    if (!Number.isFinite(n) || String(n) !== raw.replace(/^\+/, '')) {
      throw new Error(`${key} must be an integer`);
    }
    if (n < min || n > max) {
      throw new Error(`${key} must be ${min}..${max}`);
    }
    return n;
  }

  require(...names: string[]): void {
    const missing = names.filter((n) => !this.get(n));
    if (missing.length > 0) {
      throw new Error(`Missing config: ${missing.join(', ')}`);
    }
  }
}
