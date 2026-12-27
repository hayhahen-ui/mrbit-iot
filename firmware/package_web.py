"""Build a public ES3C28P image using PlatformIO and package into the single canonical web/firmware/es3c28p directory."""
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
REPO_ROOT = ROOT.parent
OUTPUT = REPO_ROOT / "web" / "firmware" / "es3c28p"
PACKAGER_JS = REPO_ROOT / "tools" / "package-es3c28p-firmware.js"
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
    boot_app0 = framework / "tools/partitions/boot_app0.bin"
    script = (
        "const { packageEs3c28pFirmware } = require(process.argv[1]);"
        "const res = packageEs3c28pFirmware({ buildDir: process.argv[2], outDir: process.argv[3], bootApp0Path: process.argv[4] });"
        "console.log(JSON.stringify(res, null, 2));"
    )
    subprocess.run(
        ["node", "-e", script, str(PACKAGER_JS), str(build_dir), str(OUTPUT), str(boot_app0)],
        cwd=REPO_ROOT,
        check=True,
    )


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        package(build(Path(tmp)))
