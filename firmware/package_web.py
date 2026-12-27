"""Build a public ES3C28P image using PlatformIO and the system GTS Root R4."""
import hashlib
import json
import shutil
import ssl
import subprocess
import sys
import tempfile
from pathlib import Path

from platformio.project.config import ProjectConfig

ROOT = Path(__file__).resolve().parent
ROOT_R4 = "349dfa4058c5e263123b398ae795573c4e1313c83fe68f93556cd5e8031b3c7d"


def build(project):
    for folder in ("src", "include"):
        shutil.copytree(ROOT / folder, project / folder,
                        ignore=shutil.ignore_patterns("secrets.h", "gateway_ca_local.h"))
    shutil.copy(ROOT / "platformio.ini", project)
    cert = next(der for der in ssl.create_default_context(cafile="/etc/ssl/certs/ca-certificates.crt").get_ca_certs(binary_form=True)
                if hashlib.sha256(der).hexdigest() == ROOT_R4)
    pem = ssl.DER_cert_to_PEM_cert(cert)
    (project / "include/gateway_ca_local.h").write_text(
        "#define MRBIT_WEB_IMAGE 1\n#define GATEWAY_CA_PEM " + json.dumps(pem) + "\n")
    subprocess.run([sys.executable, "-m", "platformio", "run", "-e", "es3c28p"],
                   cwd=project, check=True)
    return project / ".pio/build/es3c28p"


def package(build_dir):
    framework = Path(ProjectConfig.get_instance().get("platformio", "packages_dir")) / "framework-arduinoespressif32"
    subprocess.run(["node", "-e", """
      const { packageEs3c28pFirmware } = require('./tools/package-es3c28p-firmware');
      const [buildDir, bootApp0Path] = process.argv.slice(1);
      packageEs3c28pFirmware({ buildDir, bootApp0Path });
    """, str(build_dir), str(framework / "tools/partitions/boot_app0.bin")], cwd=ROOT.parent, check=True)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        package(build(Path(tmp)))
