"""Compatibility entry point for the canonical ES3C28P web package."""
import subprocess
import sys
from pathlib import Path

if __name__ == "__main__":
    root = Path(__file__).resolve().parent.parent
    subprocess.run([sys.executable, "-m", "platformio", "run", "-d", "firmware",
                    "-e", "es3c28p"], cwd=root, check=True)
    subprocess.run(["npm", "run", "package:es3c28p"], cwd=root, check=True)
