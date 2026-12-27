"""Compatibility entry point for the canonical ES3C28P web package."""
import subprocess
from pathlib import Path

if __name__ == "__main__":
    root = Path(__file__).resolve().parent.parent
    subprocess.run(["bash", "tools/build-es3c28p-release.sh", "web/firmware/es3c28p"],
                   cwd=root, check=True)
