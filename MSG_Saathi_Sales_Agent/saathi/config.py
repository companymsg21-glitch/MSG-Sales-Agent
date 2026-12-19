from pathlib import Path
import os
ROOT = Path(__file__).resolve().parent.parent

class Config:
    def __init__(self, values=None):
        self.values = {}
        env = ROOT / ".env"
        if env.exists():
            for line in env.read_text(encoding="utf-8-sig").splitlines():
                if not line.strip() or line.lstrip().startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                self.values[k.strip()] = v.strip().strip('"').strip("'")
        self.values.update(os.environ)
        self.values.update(values or {})
    def get(self, key, default=""):
        return str(self.values.get(key, default)).strip()
    def yes(self, key):
        return self.get(key).lower() in {"1", "yes", "true", "on"}
    def num(self, key, default, minimum, maximum):
        try: n = int(self.get(key, default))
        except ValueError: raise ValueError(f"{key} must be an integer")
        if not minimum <= n <= maximum: raise ValueError(f"{key} must be {minimum}..{maximum}")
        return n
    def path(self, key, default):
        return ROOT / self.get(key, default)
    def require(self, *names):
        missing = [n for n in names if not self.get(n)]
        if missing: raise ValueError("Missing config: " + ", ".join(missing))
